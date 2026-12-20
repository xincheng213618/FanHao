import { createApiClient, addQueryParam } from "./api.js?v=20260701-gallery-merge-01";
import { jasnaDetails, jasnaSummary } from "../modules/fanhao/jasna.js";
import { isTrustedNetworkFeatureAvailable } from "./client-shell.js?v=20260712-project-refactor-03";
import { createLatestRequestGate, readWithTimeout } from "../modules/fanhao/latest-request.js?v=20260717-fanhao-latest-request-01";
import { createPlaybackTimeLink, createPlaybackTimeLinkControl, parsePlaybackStart } from "./player-time-link.js";
import { createPlaybackTimeJumpControl } from "./player-time-jump.js";
import { createPlayerBookmarks } from "./player-bookmarks.js?v=20261113-player-bookmarks-01";
import { canManageWebLibrary, captureWebAccount } from "../platform/accounts/session-context.js";
import { publishWatchHistoryChange } from "./watch-history-change.js";
import { createPlayerEpisodeNavigation } from "./player-episode-navigation.js?v=20261202-episode-position-01";
import {
  createWorkMoveCleanupRetryGuard,
  fetchWorkMoveJobWithBackoff,
  workMoveCleanupRetryRequired
} from "../modules/fanhao/work-move-polling.js?v=20260811-work-move-ops-02";
import { createCompletedWorkMoveReloader } from "../modules/fanhao/work-move-completion.js?v=20261202-move-detail-owner-01";
import { createSubtitleControls } from "../modules/fanhao/subtitle-controls.js?v=20261114-player-subtitles-01";
import { matchWorkCodePrefix } from "../modules/fanhao/work-code-prefix.js";
import {
  isVrWorkForMove,
  personMoveDisplayName,
  personMoveSearchValues,
  planWorkMoveTarget,
  workMoveSourceRoot
} from "../modules/fanhao/work-move-target.js?v=20260816-vr-target-01";

const api = createApiClient();
const PLAYER_READ_TIMEOUT_MS = 30_000;
const playInfoRequests = createLatestRequestGate();
const moveRecoveryRequests = createLatestRequestGate();
const params = new URLSearchParams(window.location.search);
const workId = params.get("workId") || "";
const mediaId = params.get("mediaId") || "";
const diskDrive = params.get("diskDrive") || "";
const diskPath = params.get("diskPath") || "";
const requestedVideoId = params.get("videoId") || "";
const subtitlePreview = params.get("preview") === "1" && Boolean(workId && requestedVideoId);
let pendingLinkStart = parsePlaybackStart(params.get("t"));
let pendingLinkVideoId = "";
const returnTo = params.get("returnTo") || "";
let episodeReturnPath = "";

const els = {
  title: document.querySelector("#playerTitle"),
  notice: document.querySelector("#playerNotice"),
  noticeMessage: document.querySelector("#playerNoticeMessage"),
  retrySource: document.querySelector("#playerRetrySource"),
  stage: document.querySelector(".player-stage"),
  video: document.querySelector("#playerVideo"),
  seekControl: document.querySelector("#playerSeekControl"),
  seekRange: document.querySelector("#playerSeekRange"),
  currentTime: document.querySelector("#playerCurrentTime"),
  durationTime: document.querySelector("#playerDurationTime"),
  tools: document.querySelector("#playerTools"),
  modeText: document.querySelector("#playerModeText"),
  statusText: document.querySelector("#playerStatusText"),
  sidebar: document.querySelector("#playerSidebar"),
  toggleSidebar: document.querySelector("#toggleSidebarButton"),
  bottomControls: document.querySelector("#playerBottomControls"),
  bottomHost: document.querySelector(".player-chrome-bottom"),
  streamStart: document.querySelector("#playerStreamStart"),
  playbackRate: document.querySelector("#playerPlaybackRate"),
  skipBack: document.querySelector("#skipBackButton"),
  skipForward: document.querySelector("#skipForwardButton"),
  reloadStream: document.querySelector("#reloadStreamButton"),
  files: document.querySelector("#playerFiles"),
  filesTools: document.querySelector("#playerFilesTools"),
  fileSearch: document.querySelector("#playerFileSearch"),
  fileSearchCount: document.querySelector("#playerFileSearchCount"),
  locateFile: document.querySelector("#playerLocateFile"),
  autoNextFile: document.querySelector("#playerAutoNextFile"),
  autoNextFileOption: document.querySelector("#playerAutoNextFileOption"),
  fileSwitchTime: document.querySelector("#playerFileSwitchTime"),
  fileSwitchTimeOption: document.querySelector("#playerFileSwitchTimeOption"),
  fileNavigation: document.querySelector("#playerFileNavigation"),
  filePrevious: document.querySelector("#playerFilePrevious"),
  fileNext: document.querySelector("#playerFileNext"),
  filePosition: document.querySelector("#playerFilePosition"),
  meta: document.querySelector("#playerMeta"),
  back: document.querySelector("#backButton"),
  correctTags: document.querySelector("#correctTagsButton"),
  tagsDialog: document.querySelector("#playerTagsDialog"),
  correctActor: document.querySelector("#correctActorButton"),
  moveToPerson: document.querySelector("#moveToPersonButton"),
  openFile: document.querySelector("#openFileButton"),
  deleteLocal: document.querySelector("#deleteLocalButton"),
  copyTimeLink: document.querySelector("#copyTimeLinkButton"),
  shortcuts: document.querySelector("#playerShortcutsButton"),
  shortcutsDialog: document.querySelector("#playerShortcutsDialog"),
  timeJump: document.querySelector("#playerTimeJumpButton"),
  javdb: document.querySelector("#javdbLink")
};
const subtitleHost = document.querySelector("#playerSubtitles");
const subtitleControls = createSubtitleControls({ api, container: subtitleHost, autoLoadMatched: true });
const subtitleMenu = subtitleHost?.querySelector("details");
const episodeNavigation = createPlayerEpisodeNavigation({
  api, container: document.querySelector("#playerEpisodeNavigation"),
  dialog: document.querySelector("#playerEpisodePicker"),
  navigate: (url) => window.location.replace(url)
});

let currentWork = null;
let startupSourceRead = null;
let startupSourceInterrupted = false;
let initialWorkSelection = null;
let startupWorkInterrupted = false;
let renderedFilesWork = null;
let renderedFileVideos = null;
let renderedFileRows = [];
const renderedFileIndices = new Map();
let activeFileRow = null;
let fileSearchTerms = [];
let composingFileSearch = false;
let progressDeferredUntilPlayback = false;
let passiveResumePosition = null;
let currentVideo = null;
let tagCorrection = null;
let currentPlayInfo = null;
let playbackPreparationFailed = false;
let progressTimer = null;
let lastProgressReport = 0;
let lastProgressCheckpoint = null;
let lastKeepaliveProgress = null;
let pendingSeekProgress = null;
const sessionResumeCheckpoints = new Map();
const pendingProgressResets = new Map();
const progressSessionId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
let progressSequence = 0;
let playbackOffset = 0;
let isSeeking = false;
let player = null;
let playerControlMode = "";
let preferredPlaybackRate = null;
let frameHoldCanvas = null;
let frameHoldTimer = null;
let uiIdleTimer = null;
let pointerMoveFrame = null;
let sidebarCollapsed = false;
let streamNeedsActivation = false;
let pendingMoveJob = null;
let pendingMoveRequest = null;
let moveActionPending = false;
let movePollController = null;
let moveRecoveryPending = false;
let moveLookupTimedOut = false;
let moveRecoveryNotice = "";
let playbackSourceController = null;
let replayedSource = null;
let playbackAttempt = 0;
let sourceAutoPlay = false;
let autoNextBlockedBySeek = false;
let pendingSourcePosition = null;
let pendingSourceAutoPlay = null;
let pagePlaybackSnapshot = null;
let playerVideoEventsController = null;
const timeLinkControl = createPlaybackTimeLinkControl({
  button: els.copyTimeLink,
  status: document.querySelector("#playerTimeLinkStatus"),
  getLink: playbackTimeLinkSnapshot
});
const timeJumpControl = createPlaybackTimeJumpControl({
  button: els.timeJump,
  getPosition: () => currentVideo && currentPlayInfo ? {
    position: mediaPosition(),
    duration: usesCustomControls() || els.video?.readyState >= 1 ? mediaDuration() : 0
  } : null,
  seek: seekTo,
  formatTime: formatPlaybackTime
});
const bookmarks = createPlayerBookmarks({
  button: document.querySelector("#playerBookmarksButton"),
  dialog: document.querySelector("#playerBookmarksDialog"),
  getContext: playbackBookmarkContext,
  seek: seekTo,
  formatTime: formatPlaybackTime
});
const completedMoveReloader = createCompletedWorkMoveReloader({
  api,
  getCurrentWork: () => currentWork,
  applyWork: applyCurrentWorkDetails,
  showReloadFailure: () => showMoveRecoveryNotice("迁移已完成，但刷新作品资料失败。可重试刷新。")
});

const PLYR_DIRECT_CONTROLS = ["play-large", "play", "mute", "volume", "current-time", "duration", "progress", "fullscreen"];
const PLYR_STREAM_CONTROLS = ["play-large", "play", "mute", "volume", "fullscreen"];
const mobileSidebarQuery = window.matchMedia("(max-width: 900px)");
const PLAYER_SIDEBAR_STORAGE_KEY = "fanhao.player.sidebar-collapsed";
const PLAYER_FILE_AUTO_NEXT_KEY = "fanhao.player.file-auto-next";
const PLAYER_PLAYBACK_RATE_KEY = "fanhao.player.playback-rate";
const PLAYER_PLAYBACK_RATES = Array.from(els.playbackRate?.options || [], option => Number(option.value));
const LOCAL_MARKER_RELEASE_DELAY_MS = 900;
const ACTIVE_MOVE_STORAGE_KEY = workId ? `fanhao.work-move.${workId}` : "";
const ACTIVE_MOVE_REQUEST_STORAGE_KEY = workId ? `fanhao.work-move-request.${workId}` : "";

initializePlayerExperience();

els.back?.addEventListener("click", () => {
  if (window.opener && !window.opener.closed) {
    window.close();
    return;
  }
  window.location.href = episodeReturnPath || returnTo || (mediaId ? "/media" : diskDrive ? "/disk-usage" : "/");
});

els.openFile?.addEventListener("click", () => {
  openCurrentLocalFolder();
});

const tagsForm = els.tagsDialog.querySelector("form");
const tagsInputs = [...tagsForm.querySelectorAll('input[type="checkbox"]')];
const tagsSave = tagsForm.querySelector('[type="submit"]');
const tagsClose = tagsForm.querySelector("[data-tags-close]");
const tagsFile = tagsForm.querySelector("[data-tags-file]");
const tagsStatus = tagsForm.querySelector("[data-tags-status]");
const videoTags = tagsForm.querySelector("[data-video-tags]");
els.correctTags.addEventListener("click", openTagCorrection);
tagsForm.addEventListener("change", syncTagCorrection);
tagsForm.addEventListener("submit", saveTagCorrection);
tagsClose.addEventListener("click", () => els.tagsDialog.close());
els.tagsDialog.addEventListener("cancel", event => {
  if (tagCorrection?.saving && tagCorrection.busy) event.preventDefault();
});
els.tagsDialog.addEventListener("close", () => {
  if (els.tagsDialog.open) return;
  if (pendingTagJob(tagCorrection)) return;
  tagCorrection?.read.abort();
  tagCorrection = null;
});

els.deleteLocal?.addEventListener("click", () => {
  deleteCurrentLocalFiles();
});

els.correctActor?.addEventListener("click", () => {
  correctCurrentActorFromFolder();
});

els.moveToPerson?.addEventListener("click", handleMoveAction);

els.toggleSidebar?.addEventListener("click", () => {
  setSidebarCollapsed(!sidebarCollapsed, { persist: true });
});
subtitleMenu?.addEventListener("toggle", () => {
  if (subtitleMenu.open && !sidebarCollapsed) setSidebarCollapsed(true);
  revealPlayerUi();
});
els.filePrevious?.addEventListener("click", () => playAdjacentFile(-1));
els.fileNext?.addEventListener("click", () => playAdjacentFile(1));
els.fileSearch?.addEventListener("compositionstart", () => { composingFileSearch = true; });
els.fileSearch?.addEventListener("compositionend", () => { composingFileSearch = false; updateFileSearch(); });
els.fileSearch?.addEventListener("input", event => { if (!event.isComposing) updateFileSearch(); });
els.fileSearch?.addEventListener("search", updateFileSearch);
els.fileSearch?.addEventListener("keydown", event => {
  if (composingFileSearch || event.isComposing || event.keyCode === 229) return;
  if (event.key === "Enter" || event.key === "ArrowDown") {
    event.preventDefault();
    focusFileRow(renderedFileRows.find(row => !row.button.hidden));
  } else if (event.key === "Escape" && els.fileSearch.value) {
    event.preventDefault();
    clearFileSearch();
  }
});
els.locateFile?.addEventListener("click", () => {
  if (!activeFileRow) return;
  if (activeFileRow.button.hidden) clearFileSearch();
  focusFileRow(activeFileRow);
});
els.autoNextFile?.addEventListener("change", () => {
  try { window.localStorage.setItem(PLAYER_FILE_AUTO_NEXT_KEY, els.autoNextFile.checked ? "1" : "0"); } catch {}
});

els.streamStart?.addEventListener("click", startDeferredStream);

installPlayerVideoEvents();

els.seekRange?.addEventListener("input", () => {
  isSeeking = true;
  updateSeekDisplay(Number(els.seekRange.value || 0));
});

els.seekRange?.addEventListener("change", () => {
  seekTo(Number(els.seekRange.value || 0));
});

els.skipBack?.addEventListener("click", () => {
  skipBy(-10);
});

els.skipForward?.addEventListener("click", () => {
  skipBy(30);
});

els.reloadStream?.addEventListener("click", () => {
  reloadCurrentStream();
});
els.playbackRate?.addEventListener("change", () => {
  if (playbackSourceController) setPlaybackRate(Number(els.playbackRate.value));
});

window.addEventListener("beforeunload", flushPlaybackProgress);
els.retrySource.addEventListener("click", () => {
  if (els.retrySource.hidden || els.retrySource.getAttribute("aria-disabled") === "true") return;
  if (playbackPreparationFailed) void restorePlaybackSnapshot(capturePlaybackSnapshot());
  else void load();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushPlaybackProgress();
});
window.addEventListener("pagehide", () => {
  flushPlaybackProgress();
  if (startupSourceRead) {
    const request = startupSourceRead;
    startupSourceRead = null;
    startupSourceInterrupted = true;
    request.abort();
  }
  episodeNavigation.suspend();
  timeLinkControl.invalidate();
  timeJumpControl.invalidate();
  bookmarks.setAvailable(false);
  startupWorkInterrupted ||= Boolean(initialWorkSelection?.isCurrent());
  pagePlaybackSnapshot = startupWorkInterrupted ? null
    : tagCorrection?.released ? tagCorrection.playback : capturePlaybackSnapshot();
  if (tagCorrection) {
    tagCorrection.read.abort();
    tagCorrection = null;
    if (els.tagsDialog.open) els.tagsDialog.close();
  }
  playInfoRequests.cancel();
  resetPlaybackSource();
  stopProgressTimer();
  moveRecoveryRequests.cancel();
  moveRecoveryPending = false;
  movePollController?.abort();
  subtitleControls.reset();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    if (!currentWork) {
      if (startupSourceInterrupted) {
        startupSourceInterrupted = false;
        void load();
      }
      return;
    }
    void episodeNavigation.refresh();
    if (startupWorkInterrupted) {
      startupWorkInterrupted = false;
      void playInitialWorkVideo(false).catch(error => showNotice(error.message || "读取作品失败"));
      return;
    }
    restoreMoveJobEntry();
    const snapshot = pagePlaybackSnapshot;
    pagePlaybackSnapshot = null;
    if (snapshot) restorePlaybackSnapshot(snapshot);
    else updateSubtitleContext();
  }
});

els.stage?.addEventListener("enterfullscreen", revealPlayerUi);
els.stage?.addEventListener("exitfullscreen", revealPlayerUi);
els.stage?.addEventListener("focusin", revealPlayerUi);
document.addEventListener("keydown", handlePlayerKeyboard);
els.shortcuts?.addEventListener("click", () => els.shortcutsDialog?.showModal());
els.shortcutsDialog?.querySelector("button")?.addEventListener("click", () => els.shortcutsDialog.close());
document.addEventListener("keydown", restoreAutoplayAudioFromInteraction, { capture: true });
document.addEventListener("click", restoreAutoplayAudioFromInteraction, { capture: true });
document.addEventListener("pointerdown", (event) => {
  if (subtitleMenu?.open && !subtitleMenu.contains(event.target)) subtitleMenu.open = false;
  revealPlayerUi();
}, { passive: true });
document.addEventListener("pointermove", handlePlayerPointerMove, { passive: true });

function initializePlayerExperience() {
  let storedPreference = null;
  try {
    storedPreference = window.localStorage.getItem(PLAYER_SIDEBAR_STORAGE_KEY);
    if (els.autoNextFile) els.autoNextFile.checked = window.localStorage.getItem(PLAYER_FILE_AUTO_NEXT_KEY) === "1";
    const rate = Number(window.localStorage.getItem(PLAYER_PLAYBACK_RATE_KEY));
    if (PLAYER_PLAYBACK_RATES.includes(rate)) preferredPlaybackRate = rate;
  } catch {}
  const collapsedByDefault = mobileSidebarQuery.matches;
  setSidebarCollapsed(subtitlePreview || (storedPreference == null ? collapsedByDefault : storedPreference === "1"));
  revealPlayerUi();
}

function installPlayerVideoEvents() {
  playerVideoEventsController?.abort();
  if (!els.video) return;
  playerVideoEventsController = new AbortController();
  const listen = (type, handler) => els.video.addEventListener(type, handler, { signal: playerVideoEventsController.signal });
  listen("loadedmetadata", () => updateSeekControl());
  listen("durationchange", () => updateSeekControl());
  listen("ratechange", syncPlaybackRate);
  listen("timeupdate", () => updateSeekControl());
  listen("waiting", () => setPlaybackStatus("缓冲中", { transient: true }));
  listen("playing", () => {
    if (playbackSourceController && els.video.readyState >= 2 && !els.video.paused) {
      progressDeferredUntilPlayback = false;
      passiveResumePosition = null;
    }
    streamNeedsActivation = false;
    setPlaybackStatus(els.video.dataset.autoplayMuted === "1" ? "已静音自动播放，点击页面恢复声音" : "");
    hideFrameHold();
    scheduleUiIdle();
  });
  listen("pause", revealPlayerUi);
  listen("ended", revealPlayerUi);
  listen("seeking", () => {
    if (playbackSourceController && pendingSourcePosition == null) autoNextBlockedBySeek = sourceReachedEnd(0.05);
  });
  listen("ended", handlePlayerEnded);
  listen("error", handleVideoPlaybackError);
}

function setSidebarCollapsed(collapsed, options = {}) {
  sidebarCollapsed = Boolean(collapsed);
  if (!sidebarCollapsed && subtitleMenu) subtitleMenu.open = false;
  document.body.classList.toggle("player-sidebar-collapsed", sidebarCollapsed);
  if (els.toggleSidebar) {
    els.toggleSidebar.setAttribute("aria-expanded", sidebarCollapsed ? "false" : "true");
    els.toggleSidebar.title = sidebarCollapsed ? "显示资料与操作（I）" : "隐藏资料与操作（I）";
  }
  if (els.sidebar) {
    if (sidebarCollapsed && els.sidebar.contains(document.activeElement)) {
      els.toggleSidebar?.focus({ preventScroll: true });
    }
    els.sidebar.inert = sidebarCollapsed;
    els.sidebar.setAttribute("aria-hidden", sidebarCollapsed ? "true" : "false");
  }
  if (options.persist && !subtitlePreview) {
    try {
      window.localStorage.setItem(PLAYER_SIDEBAR_STORAGE_KEY, sidebarCollapsed ? "1" : "0");
    } catch {}
  }
}

function handlePlayerPointerMove() {
  if (pointerMoveFrame) return;
  pointerMoveFrame = window.requestAnimationFrame(() => {
    pointerMoveFrame = null;
    revealPlayerUi();
  });
}

function revealPlayerUi() {
  document.body.classList.remove("player-ui-idle");
  scheduleUiIdle();
}

function scheduleUiIdle() {
  window.clearTimeout(uiIdleTimer);
  if (!els.video || els.video.paused || els.video.ended) return;
  uiIdleTimer = window.setTimeout(() => {
    if (!els.video.paused && !els.video.ended) document.body.classList.add("player-ui-idle");
  }, 2200);
}

function handlePlayerKeyboard(event) {
  if (shouldIgnorePlayerShortcut(event)) return;
  const key = String(event.key || "").toLowerCase();
  if (key === "g") {
    event.preventDefault();
    timeJumpControl.open();
    revealPlayerUi();
    return;
  }
  if (key === "b") {
    event.preventDefault();
    bookmarks.open();
    revealPlayerUi();
    return;
  }
  if (key === "?") {
    event.preventDefault();
    els.shortcutsDialog?.showModal();
    revealPlayerUi();
    return;
  }
  if (key === "i") {
    event.preventDefault();
    setSidebarCollapsed(!sidebarCollapsed, { persist: true });
    revealPlayerUi();
    return;
  }
  if (key === "escape" && !sidebarCollapsed) {
    setSidebarCollapsed(true, { persist: true });
    revealPlayerUi();
    return;
  }
  if (!currentVideo || !currentPlayInfo || !els.video) return;
  if (key === " " || key === "k") {
    event.preventDefault();
    if (els.video.paused && streamNeedsActivation && usesCustomControls()) {
      startDeferredStream();
    } else if (els.video.paused) requestVideoPlayback({ restartEnded: true });
    else pauseVideoPlayback({ saveProgress: true });
  } else if (key === "arrowleft") {
    event.preventDefault();
    seekTo(mediaPosition() - 10);
  } else if (key === "arrowright") {
    event.preventDefault();
    seekTo(mediaPosition() + 10);
  } else if (key === "arrowup") {
    event.preventDefault();
    els.video.volume = Math.min(1, Number(els.video.volume || 0) + 0.05);
  } else if (key === "arrowdown") {
    event.preventDefault();
    els.video.volume = Math.max(0, Number(els.video.volume || 0) - 0.05);
  } else if (key === "m") {
    event.preventDefault();
    els.video.muted = !els.video.muted;
  } else if (key === "f") {
    event.preventDefault();
    player?.fullscreen?.toggle?.();
  } else if ((key === "[" || key === "]") && playbackSourceController) {
    event.preventDefault();
    const current = els.video.playbackRate;
    const rate = key === "[" ? PLAYER_PLAYBACK_RATES.findLast(value => value < current)
      : PLAYER_PLAYBACK_RATES.find(value => value > current);
    if (rate !== undefined) setPlaybackRate(rate);
  } else {
    return;
  }
  revealPlayerUi();
}

function setPlaybackRate(rate) {
  if (!els.video || !PLAYER_PLAYBACK_RATES.includes(rate)) return;
  els.video.defaultPlaybackRate = rate;
  els.video.playbackRate = rate;
  syncPlaybackRate();
}

function syncPlaybackRate() {
  if (!playbackSourceController) return;
  const rate = els.video.playbackRate;
  if (!PLAYER_PLAYBACK_RATES.includes(rate)) return;
  if (els.video.defaultPlaybackRate !== rate) els.video.defaultPlaybackRate = rate;
  if (els.playbackRate) els.playbackRate.value = String(rate);
  if (rate === preferredPlaybackRate) return;
  preferredPlaybackRate = rate;
  try { window.localStorage.setItem(PLAYER_PLAYBACK_RATE_KEY, String(rate)); } catch {}
}

function shouldIgnorePlayerShortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return true;
  if (document.querySelector("dialog[open], .player-move-dialog")) return true;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], .player-move-dialog, .player-time-link-dialog")) return true;
  return target.matches("button, a") && [" ", "enter"].includes(String(event.key || "").toLowerCase());
}

function playbackTimeLinkSnapshot() {
  if (!currentVideo || !currentPlayInfo || !playbackSourceController) return null;
  const href = new URL(window.location.href);
  if (currentWork?.diskUsage) {
    href.searchParams.set("diskDrive", currentVideo.diskDrive || diskDrive);
    href.searchParams.set("diskPath", currentVideo.diskPath || diskPath);
  }
  const position = mediaPosition();
  return { href: createPlaybackTimeLink(href.href, currentVideo.id, position), label: formatPlaybackTime(position) };
}

function playbackBookmarkContext() {
  if (!currentVideo?.id || !currentPlayInfo || !playbackSourceController || els.video.hidden) return null;
  let account;
  try { account = captureWebAccount(); } catch { return null; }
  const source = currentWork?.diskUsage
    ? ["disk", currentVideo.diskDrive || diskDrive, currentVideo.diskPath || diskPath, currentVideo.id]
    : mediaId ? ["media", mediaId, currentVideo.id] : ["work", currentWork?.id || workId, currentVideo.id];
  const hasPosition = els.video.readyState >= 1 || usesCustomControls();
  return { owner: account.owner || "guest", revision: account.revision, source, title: currentVideo.name || currentVideo.title || currentWork?.title || "",
    position: hasPosition ? mediaPosition() : null, duration: hasPosition ? mediaDuration() : 0 };
}

async function load() {
  if (startupSourceRead || currentWork) return;
  const disk = Boolean(diskDrive && diskPath);
  const gallery = !disk && Boolean(mediaId);
  if (!disk && !gallery && !workId) {
    showNotice("缺少 workId、mediaId 或磁盘视频路径");
    return;
  }
  const sourcePath = disk ? `/api/disk-usage/item?${new URLSearchParams({ drive: diskDrive, path: diskPath })}`
    : gallery ? `/api/gallery-media/${encodeURIComponent(mediaId)}` : `/api/works/${encodeURIComponent(workId)}`;
  const request = new AbortController();
  startupSourceRead = request;
  showNotice("正在读取作品", { retry: !els.retrySource.hidden, busy: true });
  document.documentElement.classList.remove("app-module-loading");
  let details;
  try {
    const data = await readWithTimeout(request, () => api(sourcePath, { signal: request.signal, cache: "no-store" }), {
      timeoutMs: PLAYER_READ_TIMEOUT_MS, timeoutMessage: "媒体资料读取超时，请重试"
    });
    if (startupSourceRead !== request) return;
    details = gallery ? data?.item : data?.work;
    if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error("媒体资料响应不完整");
  } catch (error) {
    if (startupSourceRead === request && error?.code !== "ACCOUNT_CHANGED") {
      showNotice(error?.message || "读取媒体资料失败", { retry: true });
    }
    return;
  } finally {
    if (startupSourceRead === request) startupSourceRead = null;
  }

  els.retrySource.hidden = true;
  try {
    if (gallery) {
      await openGalleryMedia(details);
      return;
    }
    applyCurrentWorkDetails(details);
    await playInitialWorkVideo(disk);
  } catch (error) {
    showNotice(error.message || "读取作品失败");
  }
}

async function playInitialWorkVideo(disk) {
  if (!disk) {
    const initialSelection = playInfoRequests.begin();
    initialWorkSelection = initialSelection;
    showNotice("正在准备播放");
    try {
      await restoreMoveJobEntry();
      if (!initialSelection.isCurrent()) return;
    } finally {
      if (initialWorkSelection === initialSelection) initialWorkSelection = null;
      initialSelection.finish();
    }
  }
  const video = selectInitialVideo(currentWork);
  if (!video) {
    showNotice(disk ? "这个磁盘文件不可播放" : "这个作品没有可播放的视频");
    return;
  }
  await playVideo(video);
}

function startDeferredStream() {
  if (!streamNeedsActivation || !usesCustomControls() || !els.video) return;
  streamNeedsActivation = false;
  setStreamPending(false);
  beginStreamSwitch(false);
  setPlaybackStatus("加载中");
  requestVideoPlayback();
}

function setStreamPending(pending) {
  const active = Boolean(pending);
  els.stage?.classList.toggle("stream-pending", active);
  if (els.streamStart) els.streamStart.hidden = !active;
}

async function openGalleryMedia(media) {
  episodeReturnPath = episodeNavigation.open(media, { mediaId, returnTo, position: params.get("episodePosition") });
  currentWork = galleryMediaAsWork(media);
  document.title = `${currentWork.title} - FanHao`;
  els.title.textContent = currentWork.title;
  renderFiles(currentWork);
  renderMeta(currentWork);
  updateTagsButton();
  updateDeleteLocalButton();
  updateCorrectActorButton();
  updateMoveToPersonButton();
  const video = selectInitialVideo(currentWork);
  if (!video) {
    showNotice("这个影视文件不可播放");
    return;
  }
  await playVideo(video);
}

function galleryMediaAsWork(media = {}) {
  const isEpisodic = media.mediaKind === "tv" || media.mediaKind === "anime";
  const metadata = media.mediaKind === "movie" ? media.movieMetadata || {} : media.tvSeries || {};
  const title = media.mediaKind === "movie"
    ? [metadata.title || metadata.movieTitle || media.title, metadata.year ? `(${metadata.year})` : ""].filter(Boolean).join(" ")
    : metadata.title || media.seriesName || media.title || "影视";
  const videos = Array.isArray(media.videos) && media.videos.length ? media.videos : [{
    id: media.id,
    name: media.title || "视频",
    title: media.title || "",
    relativePath: media.relativePath || "",
    ext: media.ext || "",
    size: media.size || 0,
    playable: Boolean(media.playable),
    progress: media.progress || null
  }];
  return {
    id: media.id,
    type: "gallery-media",
    galleryMedia: true,
    mediaKind: media.mediaKind || "",
    title,
    directoryName: media.title || title,
    relativePath: media.relativePath || "",
    personName: isEpisodic ? media.seriesName || "" : media.personName || "",
    personDisplayName: isEpisodic ? media.seriesName || "" : media.personName || "",
    sourcePaths: [media.relativePath || ""].filter(Boolean),
    videoCount: videos.length,
    playableCount: videos.filter((video) => video.playable).length,
    videoSize: media.size || videos.reduce((sum, video) => sum + Number(video.size || 0), 0),
    videos,
    progress: media.progress || videos.find((video) => video.progress)?.progress || null,
    infoSummary: {
      title,
      releaseDate: metadata.pubdate || (metadata.releaseDates || [])[0] || "",
      rating: metadata.rating || null,
      ratingCount: metadata.ratingCount || null,
      actors: metadata.actors || [],
      maker: media.kindLabel || "",
      series: isEpisodic ? media.seriesName || "" : "",
      tags: metadata.genres || []
    },
    galleryMetadata: metadata,
    category: media.category || "",
    subCategory: media.subCategory || "",
    kindLabel: media.kindLabel || "",
    size: media.size || 0
  };
}

function selectInitialVideo(work) {
  const videos = work.videos || [];
  if (subtitlePreview) return videos.find((video) => video.id === requestedVideoId) || null;
  return (
    videos.find((video) => video.id === requestedVideoId) ||
    videos.find((video) => video.id === work.progress?.videoId) ||
    videos.find((video) => video.playable) ||
    videos[0] ||
    null
  );
}

function applyCurrentWorkDetails(work) {
  const selectedVideo = work.videos?.find((video) => video.id === currentVideo?.id);
  const activeFileRemoved = currentVideo && !selectedVideo
    && (playbackSourceController !== null || pendingSourcePosition !== null);
  if (activeFileRemoved) {
    reportProgress(null, { force: true });
    stopCurrentPlayback();
  }
  currentWork = work;
  currentVideo = activeFileRemoved ? null : selectedVideo || selectInitialVideo(currentWork);
  document.title = `${currentWork.title} - FanHao`;
  els.title.textContent = currentWork.title;
  renderFiles(currentWork);
  renderMeta(currentWork);
  updateTagsButton();
  updateDeleteLocalButton();
  updateCorrectActorButton();
  updateMoveToPersonButton();
  updateOpenFileButton();
  if (activeFileRemoved) showNotice(work.videos?.length ? "当前文件已移除，请选择其他文件" : "这个作品没有可播放的视频");
}

function renderFiles(work) {
  const videos = work.videos || [];
  const reusable = renderedFilesWork === work && renderedFileRows.length === videos.length
    && els.files.children.length === videos.length && renderedFileRows.every((row, index) =>
      row.video.id === videos[index].id && els.files.children[index] === row.button);
  if (!reusable) {
    els.files.replaceChildren();
    renderedFilesWork = work;
    renderedFileIndices.clear();
    renderedFileRows = videos.map((video, index) => {
      if (!renderedFileIndices.has(video.id)) renderedFileIndices.set(video.id, index);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "player-file-button";
      const title = document.createElement("strong"), path = document.createElement("span");
      const row = { button, title, path, video };
      button.append(title, path);
      button.addEventListener("click", () => {
        if (renderedFilesWork !== work || currentWork !== work || button.parentElement !== els.files
            || !(work.videos || []).includes(row.video)) return;
        playSelectedFile(row.video);
      });
      els.files.append(button);
      return row;
    });
  }
  for (let index = 0; index < videos.length; index++) {
    const video = videos[index], row = renderedFileRows[index];
    row.video = video;
    setFileRowActive(row, video.id === currentVideo?.id);
    const title = video.name || video.title || "视频";
    const relativePath = formatLibraryPath(video.relativePath);
    const summary = jasnaSummary(video.jasna);
    const path = [relativePath, summary,
      video.progress?.percent ? Math.floor(video.progress.percent) + "%" : ""].filter(Boolean).join(" · ");
    row.searchText = normalizeFileSearch(`${title} ${relativePath} ${summary}`);
    if (row.title.textContent !== title) row.title.textContent = title;
    if (row.path.textContent !== path) row.path.textContent = path;
  }
  renderedFileVideos = work.videos;
  activeFileRow = renderedFileRows[renderedFileIndices.get(currentVideo?.id)] || null;
  if (els.filesTools) {
    els.filesTools.hidden = videos.length < 2;
    if (els.filesTools.hidden) clearFileSearch();
    else filterFileRows();
  }
  updateFileNavigation();
}

function normalizeFileSearch(value) {
  return value.normalize("NFKC").toLowerCase().replaceAll("\\", "/");
}

function updateFileSearch() {
  if (composingFileSearch || !els.fileSearch) return;
  fileSearchTerms = normalizeFileSearch(els.fileSearch.value).trim().split(/\s+/u).filter(Boolean);
  filterFileRows();
}

function clearFileSearch() {
  if (els.fileSearch) els.fileSearch.value = "";
  fileSearchTerms = [];
  filterFileRows();
}

function filterFileRows() {
  let matches = 0;
  for (const row of renderedFileRows) {
    const visible = fileSearchTerms.every(term => row.searchText.includes(term));
    row.button.hidden = !visible;
    if (visible) matches++;
  }
  if (els.fileSearchCount) els.fileSearchCount.textContent = !fileSearchTerms.length ? ""
    : matches ? `${matches} / ${renderedFileRows.length} 个文件` : "没有匹配的文件";
}

function focusFileRow(row) {
  if (!row || row.button.hidden) return;
  row.button.focus({ preventScroll: true });
  row.button.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
}

function setFileRowActive(row, active) {
  row.button.classList.toggle("active", active);
  if (active) row.button.setAttribute("aria-current", "true");
  else row.button.removeAttribute("aria-current");
}

function updateRenderedFileSelection(work) {
  // A new descriptor snapshot or duplicate ID still needs the full refresh.
  if (renderedFilesWork !== work || renderedFileVideos !== work.videos
      || renderedFileRows.length !== (work.videos?.length || 0)
      || renderedFileRows.length !== els.files.children.length
      || renderedFileIndices.size !== renderedFileRows.length) {
    renderFiles(work);
    return;
  }
  const index = renderedFileIndices.get(currentVideo?.id);
  const row = renderedFileRows[index] || null;
  if (row && (row.video !== work.videos[index] || row.button !== els.files.children[index])) {
    renderFiles(work);
    return;
  }
  if (activeFileRow !== row) {
    if (activeFileRow) setFileRowActive(activeFileRow, false);
    if (row) setFileRowActive(row, true);
    activeFileRow = row;
  }
  updateFileNavigation();
}

function currentFileIndex(videos) {
  const id = currentVideo?.id;
  const index = renderedFileIndices.get(id);
  if (renderedFilesWork === currentWork && renderedFileVideos === currentWork?.videos
      && index !== undefined && videos[index]?.id === id) return index;
  return videos.findIndex(video => video.id === id);
}

function updateFileNavigation() {
  if (els.locateFile) els.locateFile.disabled = !activeFileRow;
  const videos = currentWork?.videos || [];
  if (els.autoNextFileOption) els.autoNextFileOption.hidden = subtitlePreview || videos.length < 2;
  if (els.fileSwitchTimeOption) els.fileSwitchTimeOption.hidden = !workId || Boolean(mediaId || diskDrive || subtitlePreview) || videos.length < 2;
  if (!els.fileNavigation) return;
  const index = currentFileIndex(videos);
  els.fileNavigation.hidden = videos.length < 2 || index < 0;
  const position = `${Math.max(0, index + 1)} / ${videos.length}`;
  if (els.filePosition.textContent !== position) els.filePosition.textContent = position;
  for (const [button, offset, label] of [[els.filePrevious, -1, "上一个文件"], [els.fileNext, 1, "下一个文件"]]) {
    const target = index >= 0 ? videos[index + offset] : null;
    button.setAttribute("aria-disabled", String(!target));
    button.title = target ? `${label}：${target.name || target.title || "视频"}` : `${label}（已到边界）`;
  }
}

function playAdjacentFile(offset) {
  const videos = currentWork?.videos || [];
  const index = currentFileIndex(videos);
  const target = index >= 0 ? videos[index + offset] : null;
  if (!target || !els.fileNavigation?.isConnected || els.fileNavigation.hidden) return;
  playSelectedFile(target);
}

function useCurrentTimeForFileSwitch() {
  return Boolean(els.fileSwitchTime?.checked && els.fileSwitchTimeOption?.hidden === false);
}

function playSelectedFile(video) {
  if (useCurrentTimeForFileSwitch()) {
    if (video.id === currentVideo?.id && !playbackPreparationFailed) return;
    if (currentPlayInfo || pendingSourcePosition !== null) {
      void playVideo(video, {
        resumePosition: mediaPosition(),
        autoPlay: pendingSourceAutoPlay ?? (!els.video.paused && !els.video.ended),
        deferProgress: true
      });
      return;
    }
  }
  void playVideo(video);
}

function sourceReachedEnd(tolerance) {
  const duration = usesCustomControls() ? Number(currentPlayInfo?.duration) : Number(els.video?.duration);
  const offset = usesCustomControls() ? playbackOffset : 0;
  return Number.isFinite(duration) && duration > 0 && offset + Number(els.video?.currentTime) >= duration - tolerance;
}

function handlePlayerEnded() {
  revealPlayerUi();
  if (subtitlePreview || !playbackSourceController || !els.video.ended || pendingSourcePosition != null
      || !sourceAutoPlay || autoNextBlockedBySeek || !sourceReachedEnd(0.75)) return;
  if (els.autoNextFile?.checked && !document.querySelector("dialog[open], .player-move-dialog")) {
    const videos = currentWork?.videos || [];
    const index = currentFileIndex(videos);
    const next = index >= 0 && videos.find((video, offset) => offset > index && video.id && video.id !== currentVideo.id);
    if (next) {
      // playVideo saves the previous file before changing sources.
      void playVideo(next, { resumePosition: 0 });
      return;
    }
  }
  reportProgress(null, { force: true, skipPending: true });
}

async function playVideo(video, options = {}) {
  reportProgress(null, { force: true });
  if (currentVideo?.id !== video.id) {
    pendingSeekProgress = null;
    lastProgressCheckpoint = null;
  }
  timeLinkControl.invalidate();
  timeJumpControl.invalidate();
  bookmarks.setAvailable(false);
  if (pendingLinkStart !== null) {
    if (!pendingLinkVideoId) {
      if (requestedVideoId && requestedVideoId !== video.id) pendingLinkStart = null;
      else pendingLinkVideoId = video.id;
    } else if (pendingLinkVideoId !== video.id) pendingLinkStart = null;
  }
  const linkPosition = pendingLinkVideoId === video.id ? pendingLinkStart : null;
  progressDeferredUntilPlayback = options.deferProgress === true
    || (options.resumePosition === undefined && linkPosition > 0);
  const request = playInfoRequests.begin();
  const retrying = playbackPreparationFailed && currentVideo?.id === video.id;
  resetPlaybackSource();
  stopProgressTimer();
  currentVideo = video;
  renderJasnaInfo(video.jasna);
  subtitleControls.detachMedia();
  updateSubtitleContext(null);
  updateRenderedFileSelection(currentWork);
  updateOpenFileButton();
  updateDeleteLocalButton();
  showNotice("正在准备播放", { retry: retrying, busy: true });
  els.video.hidden = true;
  els.video.pause();
  els.video.removeAttribute("src");
  els.video.load();
  currentPlayInfo = null;
  playbackOffset = 0;
  isSeeking = false;
  const savedProgress = video.progress || (currentWork.progress?.videoId === video.id ? currentWork.progress : null);
  const savedPosition = Number(savedProgress?.position);
  const requestedResumePosition = Number(options.resumePosition !== undefined ? options.resumePosition
    : (linkPosition ?? undefined));
  const requested = Number.isFinite(requestedResumePosition);
  const sessionCheckpoint = requested ? null : sessionResumeCheckpoints.get(playbackProgressScope(video.id));
  const resumePosition = requested
    ? Math.max(0, requestedResumePosition)
    : sessionCheckpoint?.position ?? (savedPosition > 5 ? savedPosition : 0);
  const passive = requested ? options.passiveResume : Boolean(sessionCheckpoint || savedPosition > 5);
  passiveResumePosition = passive ? resumePosition : null;
  pendingSourcePosition = resumePosition;
  pendingSourceAutoPlay = options.autoPlay !== false;
  setPlyrLayoutMode(false);
  hidePlaybackControls();

  try {
    const path = currentWork?.diskUsage
      ? `/api/disk-usage/playinfo?${new URLSearchParams({ drive: video.diskDrive || diskDrive, path: video.diskPath || diskPath })}`
      : `/api/playinfo/${encodeURIComponent(video.id)}${mediaId ? "?source=gallery" : ""}`;
    const playInfo = await request.read(() => api(path, { signal: request.signal }), {
      timeoutMs: PLAYER_READ_TIMEOUT_MS, timeoutMessage: "播放信息读取超时，请重试"
    });
    if (!request.isCurrent()) return;
    if (typeof playInfo?.streamUrl !== "string" || !playInfo.streamUrl.trim()) throw new Error("播放信息不完整，请重试");
    currentPlayInfo = playInfo;
    if (playInfo.jasna) renderJasnaInfo(playInfo.jasna);
    setPlaybackStatus("准备中");
    setVideoSourceAt(resumePosition, { autoPlay: options.autoPlay !== false });
    startProgressTimer();
  } catch (error) {
    if (!request.isCurrent() || error?.code === "ACCOUNT_CHANGED") return;
    playbackPreparationFailed = true;
    showNotice(error.message || "播放失败", { retry: true });
  } finally {
    request.finish();
  }
}

function resetPlaybackSource() {
  playbackSourceController?.abort();
  playbackSourceController = null;
  playbackPreparationFailed = false;
  if (els.playbackRate) els.playbackRate.hidden = true;
  replayedSource = null;
  playbackAttempt += 1;
  sourceAutoPlay = false;
  autoNextBlockedBySeek = false;
  pendingSourcePosition = null;
  pendingSourceAutoPlay = null;
}

function setVideoSourceAt(position, options = {}) {
  if (!currentPlayInfo?.streamUrl || !els.video) return;
  resetPlaybackSource();
  const controller = new AbortController();
  playbackSourceController = controller;
  if (options.replay) replayedSource = controller;
  const sourceEvents = { once: true, signal: controller.signal };
  const mode = currentPlayInfo.mode || "direct";
  const target = clampSeekTime(position, { deferUpperBound: mode === "direct" });
  if (pendingLinkStart !== null && pendingLinkVideoId === currentVideo?.id) pendingLinkStart = target;
  pendingSourcePosition = target;
  const autoPlay = Boolean(options.autoPlay);
  sourceAutoPlay = autoPlay;
  pendingSourceAutoPlay = autoPlay;
  const customControls = mode !== "direct";
  autoNextBlockedBySeek = customControls && Number(currentPlayInfo.duration) > 0 && target >= Number(currentPlayInfo.duration);
  const deferGeneratedStream = customControls && !autoPlay;
  let streamUrl = currentPlayInfo.streamUrl;
  els.video.preload = mode === "direct" ? "auto" : "none";
  els.video.setAttribute("preload", els.video.preload);
  els.video.autoplay = false;
  configurePlyrForCurrentMode();
  if (preferredPlaybackRate !== null) setPlaybackRate(preferredPlaybackRate);
  els.video.preload = mode === "direct" ? "auto" : "none";
  playbackOffset = mode === "direct" ? 0 : Math.floor(target);
  streamNeedsActivation = deferGeneratedStream;
  setStreamPending(deferGeneratedStream);
  if (customControls && !deferGeneratedStream) {
    beginStreamSwitch(options.holdFrame);
    setPlaybackStatus(target > 0 ? "跳转中" : "加载中");
  } else if (deferGeneratedStream) {
    setPlaybackStatus("");
  }

  if (mode !== "direct" && target > 0) {
    streamUrl = addQueryParam(streamUrl, "t", Math.floor(target));
  }

  els.video.pause();
  els.video.src = streamUrl;
  updateSubtitleContext();
  els.video.hidden = false;
  if (els.playbackRate) els.playbackRate.hidden = false;
  els.notice.hidden = true;
  els.retrySource.hidden = true;
  timeLinkControl.setAvailable(true);
  timeJumpControl.setAvailable(true);
  bookmarks.setAvailable(true);

  els.video.addEventListener(
    "loadedmetadata",
    () => {
      const seekTarget = pendingSourcePosition ?? target;
      const directDuration = mode === "direct" ? els.video.duration : 0;
      const bounded = Number.isFinite(directDuration) && directDuration > 0;
      const appliedTarget = bounded ? Math.min(seekTarget, directDuration) : seekTarget;
      if (bounded && appliedTarget > 0) els.video.currentTime = appliedTarget;
      if (mode !== "direct" && appliedTarget > playbackOffset) els.video.currentTime = appliedTarget - playbackOffset;
      if (bounded && appliedTarget >= directDuration) pauseVideoPlayback();
      pendingSourcePosition = null;
      pendingSourceAutoPlay = null;
      if (passiveResumePosition !== null) passiveResumePosition = appliedTarget;
      if (mode === "direct") bindDirectSeekProgress(controller);
      if (pendingLinkVideoId === currentVideo?.id) pendingLinkStart = null;
      updateSeekControl(appliedTarget);
      if (appliedTarget !== seekTarget || (bounded && directDuration !== Number(currentPlayInfo.duration))) {
        reportProgress(appliedTarget, { force: true });
      }
      if (sourceAutoPlay && els.video.paused) {
        requestVideoPlayback({ allowMutedFallback: true });
      }
    },
    sourceEvents
  );

  if (customControls) {
    els.video.addEventListener(
      "canplay",
      () => {
        setPlaybackStatus("");
        if (sourceAutoPlay && els.video.paused) {
          requestVideoPlayback({ allowMutedFallback: true });
        }
        endStreamSwitchSoon();
      },
      sourceEvents
    );
  }

  if (deferGeneratedStream) {
    updateSeekControl(target);
    return;
  }

  els.video.load();
  if (customControls && autoPlay) {
    requestVideoPlayback({ allowMutedFallback: true });
  }
  updateSeekControl(target);
}

function updateSubtitleContext(media = els.video) {
  subtitleControls.setContext({
    workId: !mediaId && !diskDrive ? currentWork?.id : "",
    videoId: currentVideo?.id,
    video: media,
    offsetSeconds: playbackOffset,
    query: currentWork?.infoSummary?.code || currentWork?.code || ""
  });
}

function requestVideoPlayback(options = {}) {
  const source = playbackSourceController;
  if (!source || source.signal.aborted) return;
  if (options.restartEnded && els.video?.ended) {
    // A generated stream starts at its requested offset. Replaying that
    // element would only repeat the suffix, even with currentTime at zero.
    if (usesCustomControls() && playbackOffset > 0 && sourceReachedEnd(0.75)) {
      setVideoSourceAt(0, { autoPlay: true, replay: true });
      return;
    }
    replayedSource = source;
    autoNextBlockedBySeek = false;
  }
  sourceAutoPlay = true;
  if (pendingSourcePosition != null) pendingSourceAutoPlay = true;
  const attemptId = ++playbackAttempt;
  const isCurrent = () => playbackSourceController === source && !source.signal.aborted && attemptId === playbackAttempt;
  const attempt = els.video?.play?.();
  if (!attempt?.then) return;
  attempt.then(() => {
    if (!isCurrent()) return;
    if (els.video) delete els.video.dataset.playbackError;
    streamNeedsActivation = false;
    setStreamPending(false);
  }).catch((error) => {
    if (!isCurrent()) return;
    const name = String(error?.name || "PlaybackError");
    const message = String(error?.message || "播放启动失败").trim();
    if (name === "NotAllowedError" && options.allowMutedFallback && els.video && !els.video.muted) {
      els.video.muted = true;
      els.video.dataset.autoplayMuted = "1";
      setPlaybackStatus("已静音自动播放，点击页面恢复声音");
      requestVideoPlayback();
      return;
    }
    if (els.video) els.video.dataset.playbackError = `${name}: ${message}`;
    if (usesCustomControls()) {
      streamNeedsActivation = true;
      setStreamPending(true);
      setPlaybackStatus(name === "NotAllowedError" ? "点击播放" : "播放启动失败，点击重试");
    }
    console.warn("[player-play]", name, message);
  });
}

function pauseVideoPlayback({ saveProgress = false } = {}) {
  sourceAutoPlay = false;
  if (pendingSourcePosition != null) pendingSourceAutoPlay = false;
  playbackAttempt += 1;
  els.video.pause();
  // Only explicit pauses publish a frame. Source replacement and seeking to
  // the end already own their saves, and a pending source has no frame yet.
  if (saveProgress && pendingSourcePosition == null && els.video.readyState >= 1 && !els.video.ended) {
    reportProgress(null, { force: true, skipPending: true });
  }
}

function restoreAutoplayAudioFromInteraction(event) {
  // Utility dialogs and their openers preserve the current playback intent.
  if (document.querySelector("dialog[open]") ||
      event?.target?.closest?.("#playerShortcutsButton, #playerTimeJumpButton, #playerBookmarksButton, #copyTimeLinkButton, #playerPlaybackRate, #playerFileNavigation [aria-disabled='true'], #playerFilesTools, #playerSubtitles, #toggleSidebarButton, #correctTagsButton") ||
      (useCurrentTimeForFileSwitch() && event?.target?.closest?.("#playerFileNavigation button, #playerFiles .player-file-button")) ||
      (event?.type === "keydown" && (["?", "g", "b", "[", "]"].includes(String(event.key).toLowerCase()) || event.isComposing || event.keyCode === 229))) return;
  if (!els.video || els.video.dataset.autoplayMuted !== "1") return;
  delete els.video.dataset.autoplayMuted;
  els.video.muted = false;
  requestVideoPlayback();
  setPlaybackStatus("");
}

function usesCustomControls() {
  return currentPlayInfo && (currentPlayInfo.mode || "direct") !== "direct";
}

function setPlyrLayoutMode(directMode) {
  if (els.video) els.video.controls = false;
  els.stage?.classList.toggle("native-controls", Boolean(directMode));
  els.stage?.classList.toggle("stream-controls", Boolean(currentPlayInfo && !directMode));
}

function configurePlyrForCurrentMode() {
  if (!els.video || !window.Plyr || !currentPlayInfo) return;
  const directMode = (currentPlayInfo.mode || "direct") === "direct";
  const nextMode = directMode ? "direct" : "stream";
  setPlyrLayoutMode(directMode);
  if (player && playerControlMode === nextMode) return;

  const mediaState = player ? { muted: els.video.muted, volume: els.video.volume, rate: els.video.playbackRate, autoplayMuted: els.video.dataset.autoplayMuted } : null;
  if (player) {
    restorePlaybackBar();
    hideFrameHold();
    try {
      player.destroy();
    } catch {}
    // Plyr restores a fresh media clone on destroy. Adopt that visible node
    // and detach host listeners from the previous instance before continuing.
    const restoredVideo = els.stage?.querySelector("#playerVideo");
    if (restoredVideo && restoredVideo !== els.video) {
      els.video = restoredVideo;
      installPlayerVideoEvents();
    }
    player = null;
    frameHoldCanvas = null;
  }

  playerControlMode = nextMode;
  player = new window.Plyr(els.video, {
    autoplay: false,
    hideControls: false,
    controls: directMode ? PLYR_DIRECT_CONTROLS : PLYR_STREAM_CONTROLS,
    fullscreen: { container: ".player-stage" },
    iconUrl: "/vendor/plyr/plyr.svg",
    invertTime: false,
    // Plyr normally seeks on every range input. Keep its UI and pause/resume
    // behavior, but let the source-bound handler commit only the final time.
    listeners: { seek: () => false },
    keyboard: { focused: true, global: false },
    tooltips: { controls: true, seek: directMode }
  });
  if (mediaState) {
    els.video.muted = mediaState.muted;
    els.video.volume = mediaState.volume;
    els.video.playbackRate = mediaState.rate;
    if (mediaState.autoplayMuted) els.video.dataset.autoplayMuted = mediaState.autoplayMuted;
    else delete els.video.dataset.autoplayMuted;
  }
  // Plyr restores its stored rate asynchronously during construction.
  if (preferredPlaybackRate !== null) player.speed = preferredPlaybackRate;
  const currentPlayer = player;
  player.togglePlay = (playing) => {
    if (player !== currentPlayer || !els.video.isConnected) return;
    const shouldPlay = typeof playing === "boolean" ? playing : els.video.paused;
    if (shouldPlay) {
      if (streamNeedsActivation && usesCustomControls()) startDeferredStream();
      else requestVideoPlayback({ restartEnded: true });
    } else {
      pauseVideoPlayback({ saveProgress: true });
    }
  };
  placePlaybackBar();
}

function formatPlyrTime(position) {
  return formatPlaybackTime(position).padStart(5, "0");
}

function preparePointerSeek(video, signal) {
  let times = null;
  const url = new URL(video.src, location.href);
  function start() {
    if (signal.aborted || video.src !== url.href || !Number.isFinite(video.duration)) return;
    let worker;
    try {
      worker = new Worker(new URL("./player-keyframes-worker.js?v=20261218-01", import.meta.url));
    } catch { return; }
    const timer = window.setTimeout(stop, 10000);
    function stop() {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.terminate();
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onerror = stop;
    worker.onmessage = ({ data }) => {
      if (!signal.aborted && video.src === url.href) times = data;
      stop();
    };
    worker.postMessage({ url: url.href, duration: video.duration });
  }
  if (url.origin === location.origin && /\.(mp4|m4v)$/i.test(currentVideo?.ext || currentVideo?.name || "")) {
    if (video.readyState >= 2) start();
    else video.addEventListener("loadeddata", start, { once: true, signal });
  }
  return position => {
    if (!times || position <= 0 || position >= video.duration) return position;
    let lo = 0, hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < position) lo = mid + 1;
      else hi = mid;
    }
    const before = times[lo - 1] ?? -Infinity, after = times[lo] ?? Infinity;
    const key = position - before <= after - position ? before : after;
    // Keep the tail reachable past the last sync sample. Inside a GOP use
    // a 1 ms inset so time rounding cannot select the previous keyframe.
    if (position - key > video.duration - position || key + 0.001 >= video.duration) return position;
    return key === 0 ? 0 : key + 0.001;
  };
}

function bindDirectSeekProgress(source) {
  const seek = player?.elements?.inputs?.seek;
  const container = player?.elements?.container;
  if (!seek || !container) return;
  const { signal } = source;
  const video = els.video;
  const clock = player.elements.display.currentTime;
  const tooltip = player.elements.display.seekTooltip;
  const pointerTime = preparePointerSeek(video, signal);
  const ready = () => source === playbackSourceController && pendingSourcePosition === null
    && video.isConnected && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 0;
  seek.disabled = false;
  let preview = null;
  let touching = false;
  let mouseDown = false;
  function display(position, value) {
    const elapsed = formatPlyrTime(position);
    if (seek.value !== value) seek.value = value;
    seek.style.setProperty("--value", `${value}%`);
    seek.setAttribute("aria-valuenow", position);
    seek.setAttribute("aria-valuetext", `${elapsed} / ${formatPlyrTime(video.duration)}`);
    updatePlayerText(clock, elapsed);
  }
  // Mouse coordinates have more precision than the range step on long files.
  // Keyboard and touch input must never inherit a previous hover coordinate.
  const clearPointer = () => seek.removeAttribute("seek-value");
  seek.addEventListener("mousedown", event => { mouseDown = event.button === 0; }, { signal });
  seek.addEventListener("keydown", clearPointer, { signal });
  player.elements.progress?.addEventListener("mousemove", () => {
    const percent = parseFloat(tooltip?.style.left);
    if (ready() && Number.isFinite(percent)) updatePlayerText(tooltip, formatPlyrTime(pointerTime(percent / 100 * video.duration)));
  }, { signal });
  seek.addEventListener("touchstart", () => {
    touching = true;
    clearPointer();
  }, { capture: true, signal });
  // RangeTouch dispatches synthetic input/change even for a touch that
  // started on the previous file, where the same slider was still in use.
  for (const type of ["touchmove", "touchend"]) {
    seek.addEventListener(type, event => {
      if (!touching) event.stopImmediatePropagation();
      if (type === "touchend") touching = false;
    }, { capture: true, signal });
  }
  seek.addEventListener("input", () => {
    const percent = Number(seek.getAttribute("seek-value") ?? seek.value);
    clearPointer();
    if (!ready() || !Number.isFinite(percent)) return;
    const pointer = mouseDown || touching;
    const raw = Math.max(0, Math.min(1, percent / seek.max)) * video.duration;
    const position = pointer ? pointerTime(raw) : raw;
    preview = { position, value: seek.value, pointer };
    display(position, seek.value);
  }, { signal });
  // Pausing queues a timeupdate. Plyr may repaint the old frame after input.
  for (const type of ["timeupdate", "seeking", "seeked"]) {
    video.addEventListener(type, () => {
      if (preview) display(preview.position, preview.value);
    }, { signal });
  }
  function commitRange() {
    mouseDown = false;
    if (!preview) return;
    // RangeTouch can supply the final touch coordinate only on change.
    let target = preview.position;
    if (seek.value !== preview.value) {
      const raw = seek.valueAsNumber / seek.max * video.duration;
      target = preview.pointer ? pointerTime(raw) : raw;
    }
    preview = null;
    if (!ready()) return;
    if (target >= video.duration) seek.removeAttribute("play-on-seeked");
    seekTo(target);
  }
  seek.addEventListener("change", commitRange, { signal });
  // Commit before Plyr resumes on mouseup. The subsequent change is a no-op.
  seek.addEventListener("mouseup", commitRange, { capture: true, signal });
  function cancel() {
    touching = false;
    mouseDown = false;
    const resume = seek.hasAttribute("play-on-seeked");
    seek.removeAttribute("play-on-seeked");
    clearPointer();
    if (signal.aborted) {
      // A direct-to-direct file switch reuses the same native range.
      seek.disabled = true;
      return;
    }
    if (!ready()) return;
    if (preview) display(video.currentTime, String(video.currentTime / video.duration * seek.max));
    preview = null;
    if (resume) requestVideoPlayback();
  }
  seek.addEventListener("pointercancel", cancel, { signal });
  seek.addEventListener("touchcancel", cancel, { signal });
  signal.addEventListener("abort", cancel, { once: true });
  // The bundled player handles these in its container keydown listener.
  // It suppresses the range input events and ignores repeated number keys.
  container.addEventListener("keydown", event => {
    if (!ready() || !event.defaultPrevented || event.isComposing || event.keyCode === 229
      || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight" || (!event.repeat && /^[0-9]$/.test(event.key))) saveSeekProgress(mediaPosition());
  }, { signal });
}

function placePlaybackBar() {
  const controls = player?.elements?.controls;
  if (!controls) return;
  els.bottomHost.hidden = true;
  const fullscreen = controls.querySelector('[data-plyr="fullscreen"]');
  controls.insertBefore(els.bottomControls, fullscreen);
  if (usesCustomControls()) {
    controls.prepend(els.seekControl);
    const volume = controls.querySelector(".plyr__volume");
    if (volume) volume.after(els.durationTime, els.tools);
  }
}

function restorePlaybackBar() {
  els.bottomHost.append(els.bottomControls);
  els.bottomHost.hidden = false;
  if (els.seekControl.parentElement === els.stage) return;
  els.seekRange.after(els.durationTime);
  els.seekControl.append(els.tools);
  els.stage.append(els.seekControl);
}

function ensureFrameHoldCanvas() {
  if (frameHoldCanvas?.isConnected) return frameHoldCanvas;
  const videoWrapper = player?.elements?.container?.querySelector(".plyr__video-wrapper");
  if (!videoWrapper) return null;
  frameHoldCanvas = document.createElement("div");
  frameHoldCanvas.className = "player-frame-hold";
  frameHoldCanvas.hidden = true;
  videoWrapper.append(frameHoldCanvas);
  return frameHoldCanvas;
}

function beginStreamSwitch(holdFrame) {
  els.stage?.classList.add("stream-switching");
  if (holdFrame) showFrameHold();
}

function endStreamSwitchSoon() {
  window.setTimeout(hideFrameHold, 160);
}

function showFrameHold() {
  const hold = ensureFrameHoldCanvas();
  if (!hold || !els.video || !els.video.videoWidth || !els.video.videoHeight) return;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = els.video.videoWidth;
    canvas.height = els.video.videoHeight;
    canvas.getContext("2d").drawImage(els.video, 0, 0, canvas.width, canvas.height);
    hold.style.backgroundImage = `url("${canvas.toDataURL("image/jpeg", 0.86)}")`;
    hold.classList.remove("fading");
    hold.hidden = false;
    window.clearTimeout(frameHoldTimer);
    frameHoldTimer = window.setTimeout(hideFrameHold, 6000);
  } catch {
    hold.hidden = true;
  }
}

function hideFrameHold() {
  if (!frameHoldCanvas || frameHoldCanvas.hidden) {
    els.stage?.classList.remove("stream-switching");
    return;
  }
  window.clearTimeout(frameHoldTimer);
  frameHoldCanvas.classList.add("fading");
  frameHoldTimer = window.setTimeout(() => {
    if (!frameHoldCanvas) return;
    frameHoldCanvas.hidden = true;
    frameHoldCanvas.style.backgroundImage = "";
    frameHoldCanvas.classList.remove("fading");
    els.stage?.classList.remove("stream-switching");
  }, 200);
}

function skipBy(seconds) {
  if (!currentVideo || !currentPlayInfo || !usesCustomControls()) return;
  seekTo(mediaPosition() + seconds);
}

function reloadCurrentStream() {
  if (!currentVideo || !currentPlayInfo || !els.video || !usesCustomControls()) return;
  const wasPaused = els.video.paused;
  setVideoSourceAt(mediaPosition(), { autoPlay: !wasPaused, holdFrame: true });
}

function saveSeekProgress(target) {
  progressDeferredUntilPlayback = false;
  passiveResumePosition = null;
  if (pendingLinkStart !== null && pendingLinkVideoId === currentVideo.id) pendingLinkStart = target;
  reportProgress(target, { force: true, explicitSeek: true, resetAtStart: target === 0 });
}

function seekTo(position) {
  if (!currentVideo || !currentPlayInfo || !els.video) return;
  const target = clampSeekTime(position);
  const wasPaused = els.video.paused;
  isSeeking = false;

  if ((currentPlayInfo.mode || "direct") === "direct") {
    if (els.video.readyState >= 1 && Number.isFinite(els.video.duration) && els.video.duration > 0 && target <= els.video.duration) {
      els.video.currentTime = target;
      if (pendingSourcePosition != null) pendingSourcePosition = target;
      if (target >= els.video.duration) pauseVideoPlayback();
    } else {
      pendingSourcePosition = target;
    }
    updateSeekControl(target);
    saveSeekProgress(target);
    return;
  }

  saveSeekProgress(target);
  setVideoSourceAt(target, { autoPlay: !wasPaused, holdFrame: true });
}

function mediaDuration() {
  const elementDuration = Number(els.video?.duration || 0);
  if (currentPlayInfo && (currentPlayInfo.mode || "direct") === "direct" && els.video.readyState >= 1
      && Number.isFinite(elementDuration) && elementDuration > 0) return elementDuration;
  const probedDuration = Number(currentPlayInfo?.duration || 0);
  if (Number.isFinite(probedDuration) && probedDuration > 0) return probedDuration;
  const savedDuration = Number(currentVideo?.progress?.duration || currentWork?.progress?.duration || 0);
  if (Number.isFinite(savedDuration) && savedDuration > 0) return savedDuration;
  const metadataDuration = Number(currentWork?.infoSummary?.durationMinutes || 0) * 60;
  if (Number.isFinite(metadataDuration) && metadataDuration > 0) return metadataDuration;
  return Number.isFinite(elementDuration) && elementDuration > 0 ? elementDuration : 0;
}

function mediaPosition() {
  if (pendingSourcePosition != null) return clampSeekTime(pendingSourcePosition);
  const elementPosition = Number(els.video?.currentTime || 0);
  const position = (currentPlayInfo?.mode || "direct") === "direct" ? elementPosition : playbackOffset + elementPosition;
  return clampSeekTime(position);
}

function clampSeekTime(position, { deferUpperBound = false } = {}) {
  const duration = mediaDuration();
  const number = Number(position || 0);
  const value = Number.isFinite(number) ? Math.max(0, number) : 0;
  // Probe hints can be shorter than a valid saved position. Direct metadata
  // supplies the real upper bound; keep pending intent intact until then.
  const pendingDirect = (currentPlayInfo?.mode || "direct") === "direct" && Number(els.video?.readyState || 0) < 1;
  if (duration > 0 && !deferUpperBound && !pendingDirect) return Math.min(value, duration);
  return value;
}

function updateSeekControl(position = mediaPosition()) {
  const duration = mediaDuration();
  const available = Boolean(currentVideo && currentPlayInfo);
  if (!els.seekControl || !els.seekRange || !available || !usesCustomControls()) {
    hidePlaybackControls({ clearMode: false });
    updatePlaybackToolState();
    return;
  }

  if (els.seekControl.hidden) els.seekControl.hidden = false;
  if (!duration) {
    resetSeekRange();
    updateSeekDisplay(0);
    updatePlaybackToolState();
    return;
  }

  if (els.seekRange.disabled) els.seekRange.disabled = false;
  const maximum = String(duration);
  if (els.seekRange.max !== maximum) els.seekRange.max = maximum;
  if (!isSeeking) {
    const value = String(clampSeekTime(position));
    if (els.seekRange.value !== value) els.seekRange.value = value;
  }
  updateSeekDisplay(isSeeking ? Number(els.seekRange.value || 0) : position);
  updatePlaybackToolState();
}

function updateSeekDisplay(position) {
  const duration = mediaDuration();
  const safePosition = duration > 0 ? Math.min(Math.max(0, Number(position || 0) || 0), duration) : 0;
  const elapsed = formatPlaybackTime(safePosition), total = formatPlaybackTime(duration);
  updatePlayerText(els.currentTime, elapsed);
  updatePlayerText(els.durationTime, usesCustomControls() ? `${elapsed} / ${total}` : total);
}

function resetSeekRange() {
  const range = els.seekRange;
  if (!range) return;
  if (!range.disabled) range.disabled = true;
  if (range.value !== "0") range.value = "0";
  if (range.max !== "0") range.max = "0";
}

function hideSeekControlOnly() {
  if (els.seekControl?.hidden === false) els.seekControl.hidden = true;
  resetSeekRange();
  updateSeekDisplay(0);
}

function hidePlaybackControls({ clearMode = true } = {}) {
  if (els.stage?.classList.contains("stream-switching")) els.stage.classList.remove("stream-switching");
  hideSeekControlOnly();
  if (els.tools?.hidden === false) els.tools.hidden = true;
  if (clearMode) updatePlayerText(els.modeText, "");
  updatePlayerText(els.statusText, "");
}

function updatePlaybackToolState() {
  const available = Boolean(currentVideo && currentPlayInfo && usesCustomControls());
  if (els.tools?.hidden === available) els.tools.hidden = !available;
  if (els.skipBack?.disabled === available) els.skipBack.disabled = !available;
  if (els.skipForward?.disabled === available) els.skipForward.disabled = !available;
  if (els.reloadStream?.disabled === available) els.reloadStream.disabled = !available;
  updatePlayerText(els.modeText, playbackModeText());
}

function setPlaybackStatus(message) {
  updatePlayerText(els.statusText, String(message || "").trim());
  updatePlaybackToolState();
}

function updatePlayerText(element, text) {
  if (element && element.textContent !== text) element.textContent = text;
}

function playbackModeText() {
  if (!currentPlayInfo) return "";
  const details = [
    videoExtensionLabel(currentVideo),
    currentPlayInfo.label || modeLabel(currentPlayInfo.mode),
    codecPairLabel(currentPlayInfo)
  ].filter(Boolean);
  return details.join(" · ");
}

function modeLabel(mode) {
  if (mode === "direct") return "原生直连";
  if (mode === "remux") return "快速重封装";
  if (mode === "transcode") return "智能转码";
  return "";
}

function codecPairLabel(playInfo) {
  const videoCodec = String(playInfo?.videoCodec || "").trim();
  const audioCodec = String(playInfo?.audioCodec || "").trim();
  return [videoCodec, audioCodec].filter(Boolean).join("/");
}

function videoExtensionLabel(video) {
  return String(video?.ext || video?.name?.split(".").pop() || "").replace(/^\./, "").toUpperCase();
}

function videoErrorMessage() {
  const message = "播放中断，可刷新流或换一个文件";
  if (!currentPlayInfo) return message;
  return `${message} · ${playbackModeText()}`;
}

function handleVideoPlaybackError() {
  const fallbackStreamUrl = String(currentPlayInfo?.fallbackStreamUrl || "").trim();
  if ((currentPlayInfo?.mode || "direct") === "direct" && fallbackStreamUrl) {
    const resumePosition = mediaPosition();
    const autoPlay = pendingSourceAutoPlay ?? (!els.video.paused && !els.video.ended);
    currentPlayInfo = {
      ...currentPlayInfo,
      mode: "transcode",
      label: currentPlayInfo.hasNvenc ? "GPU 兼容转码" : "兼容转码",
      streamUrl: fallbackStreamUrl,
      fallbackStreamUrl: ""
    };
    setPlaybackStatus("直连失败，正在切换兼容播放");
    setVideoSourceAt(resumePosition, { autoPlay, holdFrame: true });
    return;
  }
  setPlaybackStatus(videoErrorMessage());
}

function formatPlaybackTime(seconds) {
  const totalSeconds = Math.max(0, Math.floor(Number(seconds || 0) || 0));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const rest = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  }
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function renderJasnaInfo(info) {
  const container = document.getElementById("playerJasna");
  container.hidden = !info;
  container.replaceChildren(...(info ? [jasnaDetails(info)] : []));
}

function renderMeta(work) {
  const info = work.infoSummary || {};
  renderJasnaInfo(currentPlayInfo?.jasna || currentVideo?.jasna);
  els.meta.innerHTML = "";
  if (els.javdb) {
    els.javdb.hidden = true;
    els.javdb.removeAttribute("href");
  }
  if (work.galleryMedia) {
    renderGalleryMediaMeta(work);
    return;
  }
  if (work.diskUsage) {
    appendMeta("来源", `空间 · ${work.diskDrive || "磁盘"}`);
    appendMeta("标题", work.title || "");
    appendMeta("格式", videoExtensionLabel((work.videos || [])[0]));
    appendMeta("大小", formatFileSize(work.videoSize));
    appendMeta("路径", work.relativePath || "");
    return;
  }
  appendMeta("番号", workCodeValue(info.code || work.code));
  appendMeta("标题", info.title || work.title || "");
  appendMeta("日期", info.releaseDate || "");
  appendMeta("时长", info.durationMinutes ? `${info.durationMinutes} 分钟` : "");
  appendMeta("评分", info.rating ? `${info.rating} 分${info.ratingCount ? `，${info.ratingCount} 人评价` : ""}` : "");
  const actors = actorItems(work);
  if (actors.length) {
    appendEntityRow("演员", actors);
  } else {
    appendMeta("演员", work.personDisplayName || "");
  }
  const makers = makerItems(work);
  if (makers.length) appendEntityRow("片商", makers);
  const series = seriesItems(work);
  if (series.length) appendEntityRow("系列", series);
  const tags = tagItems(work);
  if (tags.length) appendEntityRow("标签", tags);
  const url = info.javdbUrl || work.javdbUrl || "";
  if (url) {
    els.javdb.href = url;
    els.javdb.hidden = false;
  }
}

function renderGalleryMediaMeta(work) {
  const metadata = work.galleryMetadata || {};
  const isEpisodic = work.mediaKind === "tv" || work.mediaKind === "anime";
  appendMeta("类型", work.mediaKind === "anime" ? "动漫" : work.mediaKind === "tv" ? "电视剧" : "电影");
  appendMeta("标题", work.title || "");
  appendMeta(isEpisodic ? "首播" : "上映", metadata.pubdate || (metadata.releaseDates || []).join(" / "));
  appendMeta("评分", metadata.rating ? `${metadata.rating} 分${metadata.ratingCount ? `，${metadata.ratingCount} 人评价` : ""}` : "");
  appendMeta("分类", [work.category, work.subCategory].filter(Boolean).join(" / "));
  appendMeta("系列", isEpisodic ? work.personDisplayName || "" : "");
  const people = uniqueTextList([...(metadata.directors || []), ...(metadata.actors || [])]);
  if (people.length) appendEntityRow("演职员", people.slice(0, 16).map((name) => ({ name })));
  const genres = uniqueTextList(metadata.genres || []);
  if (genres.length) appendEntityRow("标签", genres.map((name) => ({ name })));
  appendMeta("地区语言", [(metadata.countries || []).join(" / "), (metadata.languages || []).join(" / ")].filter(Boolean).join(" · "));
  appendMeta("片长", (metadata.durations || []).join(" / ") || metadata.episodeDuration || "");
  appendMeta("IMDb", metadata.imdbId || "");
  appendMeta("文件", work.directoryName || "");
  appendMeta("路径", work.relativePath || "");
}

function workCodeValue(value) {
  const code = String(value || "").trim();
  const match = matchWorkCodePrefix(code);
  if (!match) return code;
  const link = document.createElement("a");
  link.href = `/fanhao/codes?${new URLSearchParams({ prefix: match.prefix })}`;
  link.className = "player-code-prefix-link";
  link.textContent = code.slice(match.start, match.end);
  link.setAttribute("aria-label", `浏览 ${match.prefix} 前缀作品`);
  const content = document.createDocumentFragment();
  content.append(code.slice(0, match.start), link, code.slice(match.end));
  return content;
}

function appendMeta(label, value) {
  const content = value instanceof Node ? value : String(value || "").trim();
  if (!content) return;
  const row = document.createElement("div");
  row.className = "player-meta-row";
  const key = document.createElement("span");
  key.textContent = label;
  const val = document.createElement("span");
  val.append(content);
  row.append(key, val);
  els.meta.append(row);
}

function appendEntityRow(label, items) {
  const row = document.createElement("div");
  row.className = "player-entity-row";
  const key = document.createElement("span");
  key.textContent = label;
  const chips = document.createElement("div");
  chips.className = "player-entity-chips";

  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "player-entity-chip";
    button.textContent = item.name;
    button.title = item.personId ? `返回人物：${item.name}` : item.url ? `打开：${item.url}` : `返回搜索：${item.name}`;
    button.addEventListener("click", () => {
      if (item.personId) {
        navigateLibrary(`/?personId=${encodeURIComponent(item.personId)}`);
      } else if (item.url) {
        window.open(item.url, "_blank", "noreferrer");
      } else {
        navigateLibrary(`/?q=${encodeURIComponent(item.name)}`);
      }
    });
    chips.append(button);
  }

  row.append(key, chips);
  els.meta.append(row);
}

function actorItems(work) {
  const info = work.infoSummary || {};
  const linkMap = entityLinkMap(info.actorLinks || work.infoMetadata?.actorLinks || []);
  const actors = uniqueTextList(info.actors || []);
  if (actors.length) {
    return actors.map((name) => ({ name, personId: matchingPersonId(name, work), url: linkMap.get(entityKey(name)) || "" }));
  }
  const fallback = work.personDisplayName || work.personName || "";
  return fallback ? [{ name: fallback, personId: work.personId || "" }] : [];
}

function tagItems(work) {
  const info = work.infoSummary || {};
  const linkMap = entityLinkMap(info.tagLinks || work.infoMetadata?.tagLinks || []);
  const tags = Array.isArray(info.tags) && info.tags.length ? info.tags : work.infoMetadata?.tags || [];
  return uniqueTextList(tags).map((name) => ({ name, url: linkMap.get(entityKey(name)) || "" }));
}

function makerItems(work) {
  const info = work.infoSummary || {};
  return uniqueEntityItems([
    { name: info.maker, url: cleanRemoteUrl(info.makerUrl || work.infoMetadata?.makerUrl) },
    { name: info.label, url: cleanRemoteUrl(info.labelUrl || work.infoMetadata?.labelUrl) }
  ]);
}

function seriesItems(work) {
  const info = work.infoSummary || {};
  return uniqueEntityItems([{ name: info.series, url: cleanRemoteUrl(info.seriesUrl || work.infoMetadata?.seriesUrl) }]);
}

function matchingPersonId(name, work) {
  return sameText(name, work.personDisplayName) || sameText(name, work.personName) ? work.personId || "" : "";
}

function uniqueTextList(values) {
  const seen = new Set();
  const list = [];
  for (const value of Array.isArray(values) ? values : []) {
    const text = String(value || "").trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    list.push(text);
  }
  return list;
}

function sameText(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function uniqueEntityItems(items) {
  const seen = new Set();
  const output = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item?.name || "").trim();
    if (!name) continue;
    const key = entityKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({ ...item, name });
  }
  return output;
}

function entityLinkMap(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item?.name || item?.label || item?.text || "").trim();
    const url = cleanRemoteUrl(item?.url || item?.href || "");
    if (name && url) map.set(entityKey(name), url);
  }
  return map;
}

function entityKey(value) {
  return String(value || "").trim().toLowerCase();
}

function cleanRemoteUrl(value) {
  const url = String(value || "").trim();
  return /^https?:\/\//i.test(url) ? url : "";
}

function navigateLibrary(url) {
  if (window.opener && !window.opener.closed) {
    window.opener.location.href = url;
    window.opener.focus?.();
    window.close();
    return;
  }
  window.location.href = url;
}

function tagChanges(owner) {
  return tagsInputs.filter(input => {
    if (input.value === "A") return input.checked !== owner.markedA;
    return owner.file && input.checked !== Boolean(owner.file.tags[input.value.toLowerCase()]);
  });
}

function pendingTagJob(owner) {
  return owner?.jobId && !owner.completed && !owner.stopped && !owner.read.signal.aborted;
}

function syncTagCorrection() {
  const owner = tagCorrection;
  if (!owner) return;
  const continuing = Boolean(owner.request || owner.verifyA || owner.confirmA);
  for (const input of tagsInputs) input.disabled = owner.busy || continuing || (input.value !== "A" && !owner.file);
  tagsClose.disabled = owner.busy && owner.saving === true;
  tagsClose.textContent = continuing ? "关闭" : "取消";
  tagsSave.disabled = owner.busy || owner.stopped || (!continuing && !tagChanges(owner).length);
  tagsSave.textContent = owner.action === "refresh" ? "仅刷新馆藏" : owner.action === "resume" ? "继续收尾"
    : owner.request ? "继续查看" : owner.verifyA ? "核对 A 标记" : owner.confirmA ? "继续设置 A 标记" : "保存";
}

async function openTagCorrection() {
  if (els.correctTags.hidden || !currentWork || els.tagsDialog.open) return;
  if (pendingTagJob(tagCorrection) && tagCorrection.workId === currentWork.id
    && (currentVideo?.id === tagCorrection.videoId || (!currentVideo && tagCorrection.released))) {
    els.tagsDialog.showModal();
    return;
  }
  tagCorrection?.read.abort();
  const owner = {
    workPath: `/api/works/${encodeURIComponent(currentWork.id)}`,
    workId: currentWork.id,
    videoId: currentVideo?.id,
    markedA: (currentWork.localMarkers || []).includes("A"),
    file: null,
    read: new AbortController(),
    busy: Boolean(currentVideo)
  };
  tagCorrection = owner;
  tagsForm.reset();
  tagsInputs[0].checked = owner.markedA;
  tagsFile.textContent = currentVideo?.name || "";
  videoTags.hidden = !owner.videoId;
  tagsStatus.textContent = owner.videoId ? "正在读取视频标签…" : "";
  syncTagCorrection();
  els.tagsDialog.showModal();
  if (!owner.videoId) return;
  try {
    const file = await api(`${owner.workPath}/video-markers?${new URLSearchParams({ videoId: owner.videoId })}`, { signal: owner.read.signal });
    if (tagCorrection !== owner || !els.tagsDialog.open) return;
    if (String(file?.videoId) !== String(owner.videoId) || !file.name ||
      !tagsInputs.slice(1).every(input => typeof file.tags?.[input.value.toLowerCase()] === "boolean")) {
      throw new Error("未读取到当前视频的完整标签，请关闭后重新读取。");
    }
    owner.file = file;
    tagsFile.textContent = file.name;
    for (const input of tagsInputs.slice(1)) input.checked = Boolean(file.tags[input.value.toLowerCase()]);
    tagsStatus.textContent = "";
  } catch (error) {
    if (tagCorrection === owner && els.tagsDialog.open) tagsStatus.textContent = error.message || "读取视频标签失败。";
  } finally {
    owner.busy = false;
    if (tagCorrection === owner) syncTagCorrection();
  }
}

async function waitForVideoTags(owner, job) {
  const endpoint = `${owner.workPath}/video-markers?${new URLSearchParams({ jobId: owner.jobId })}`;
  // The user consented to the action shown on the button, for this job only.
  const action = owner.action;
  owner.action = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (!job) ({ job } = await api(endpoint, { signal: owner.read.signal }));
    owner.read.signal.throwIfAborted();
    if (job?.id !== owner.jobId || typeof job.active !== "boolean") {
      throw new Error("未收到原任务的有效回执，请继续查看。");
    }
    if (!job.active) {
      if (job.state === "completed" && !job.libraryRefresh?.pending) return;
      if (job.state === "committed") {
        if (job.libraryRefresh && (job.libraryRefresh.state !== "pending" || job.libraryRefresh.pending !== true)) {
          throw new Error("尚未确认馆藏刷新状态，请继续查看。");
        }
        const next = job.libraryRefresh ? "refresh" : "resume";
        if (attempt === 0 && action === next) {
          tagsStatus.textContent = next === "refresh" ? "正在刷新馆藏…" : "正在完成原任务…";
          ({ job } = await api(endpoint, { method: "POST", signal: owner.read.signal, body: { action, videoId: owner.videoId } }));
          continue;
        }
        owner.action = next;
        throw new Error(next === "refresh" ? "视频文件已处理。仅刷新馆藏不会再次改名。" : "原任务仍需完成文件收尾，请确认后继续。");
      }
      if (["blocked", "interrupted", "cancelled"].includes(job.state)) {
        owner.stopped = true;
        throw new Error((job.error || "视频标签更新已中断。") + "请关闭后重新读取标签，或在视频洗版的执行队列中核对。");
      }
      throw new Error("原任务状态尚未确认，请继续查看。");
    }
    await delay(500);
    owner.read.signal.throwIfAborted();
    job = null;
  }
  throw new Error("视频标签正在后台更新，请继续查看进度。");
}

async function saveVideoTags(owner) {
  const endpoint = `${owner.workPath}/video-markers`;
  const { signal } = owner.read;
  let job;
  if (!owner.request) {
    const tags = Object.fromEntries(tagsInputs.slice(1).map(input => [input.value.toLowerCase(), input.checked]));
    owner.request = { videoId: owner.videoId, name: owner.file.name, tags };
    let receipt;
    try { receipt = await api(endpoint, { method: "POST", signal, body: owner.request }); }
    catch (error) {
      if (error.status >= 400 && error.status < 500) owner.request = null;
      throw error;
    }
    signal.throwIfAborted();
    job = receipt?.job;
    if (String(receipt?.videoId) !== String(owner.videoId) ||
      (job ? typeof job.id !== "string" || !job.id : receipt?.changed !== false)) {
      throw new Error("未收到当前视频的订正回执，请继续查看以核对标签。");
    }
    owner.jobId = job?.id;
  }
  if (owner.jobId && !owner.completed) {
    await waitForVideoTags(owner, job);
    owner.completed = true;
  }
  const { work } = await api(owner.workPath, { signal });
  const file = await api(`${endpoint}?${new URLSearchParams({ videoId: owner.videoId })}`, { signal });
  signal.throwIfAborted();
  if (!work || String(work.id) !== String(owner.workId) || String(file?.videoId) !== String(owner.videoId)
    || !Object.entries(owner.request.tags).every(([key, value]) => file.tags?.[key] === value)) {
    throw new Error("读回的视频标签与提交内容不一致或缺失。继续查看只会核对标签，也可关闭后重新读取。");
  }
  owner.file = file;
  owner.jobId = owner.request = null;
  owner.completed = false;
  tagsFile.textContent = file.name;
  applyCurrentWorkDetails(work);
}

async function saveWorkMarker(owner) {
  const enabled = tagsInputs[0].checked;
  const { signal } = owner.read;
  const verify = owner.verifyA;
  owner.verifyA = true;
  let result;
  try {
    result = verify ? await api(owner.workPath, { signal })
      : await api(`${owner.workPath}/local-marker`, { method: "POST", signal, body: { marker: "A", enabled } });
  } catch (error) {
    if (!verify && error.status >= 400 && error.status < 500) owner.verifyA = false;
    throw error;
  }
  signal.throwIfAborted();
  const work = result?.work;
  if (!work || String(work.id) !== String(owner.workId) || !Array.isArray(work.localMarkers) || work.localMarkers.includes("A") !== enabled) {
    throw new Error("尚未确认 A 标记已按要求更新。请核对当前状态，核对时不会再次修改目录。");
  }
  applyCurrentWorkDetails(work);
  owner.markedA = enabled;
  owner.verifyA = owner.confirmA = false;
}

async function saveTagCorrection(event) {
  event.preventDefault();
  const owner = tagCorrection;
  if (owner?.busy || !owner || tagsSave.disabled || currentWork?.id !== owner.workId) return;
  if ((!owner.released || currentVideo) && currentVideo?.id !== owner.videoId) {
    tagsStatus.textContent = "当前视频已切换，请重新打开订正标签。";
    return;
  }
  const changes = tagChanges(owner);
  const changeA = changes.some(input => input.value === "A");
  const continuing = Boolean(owner.request);
  owner.busy = true;
  owner.saving = true;
  syncTagCorrection();
  try {
    if (!owner.released && !owner.verifyA && (!continuing || owner.action === "resume")) {
      const snapshot = capturePlaybackSnapshot();
      owner.playback = snapshot;
      if (snapshot) {
        tagsStatus.textContent = "正在释放播放文件…";
        reportProgress(snapshot.position, { force: true });
        stopCurrentPlayback();
        owner.released = true;
        await delay(LOCAL_MARKER_RELEASE_DELAY_MS);
        owner.read.signal.throwIfAborted();
      }
    }
    tagsStatus.textContent = continuing || owner.verifyA ? "正在核对标签…" : "正在保存标签…";
    if (continuing || changes.some(input => input.value !== "A")) await saveVideoTags(owner);
    owner.read.signal.throwIfAborted();
    if (changeA && continuing) {
      owner.confirmA = true;
      tagsStatus.textContent = "视频标签已确认。设置 A 标记可能会重命名作品目录，请单独确认。";
    } else if (changeA || owner.verifyA) await saveWorkMarker(owner);
    if (owner.released) await restorePlaybackSnapshot(owner.playback);
    owner.released = false;
    if (tagCorrection === owner && !owner.confirmA) els.tagsDialog.close();
  } catch (error) {
    if (tagCorrection !== owner || owner.read.signal.aborted) return;
    const missingJob = pendingTagJob(owner) && error.status === 404;
    if (missingJob) owner.stopped = true;
    if (owner.released && !pendingTagJob(owner)) {
      await restorePlaybackSnapshot(owner.playback);
      owner.released = false;
    }
    tagsStatus.textContent = missingJob ? "找不到原订正任务，请关闭后重新读取标签。" : error.message || "订正标签失败。";
  } finally {
    owner.busy = false;
    if (tagCorrection === owner && els.tagsDialog.open) syncTagCorrection();
  }
}

function capturePlaybackSnapshot() {
  if (!currentVideo?.id) return null;
  const hasPreparedPlayback = Boolean(currentPlayInfo);
  return {
    videoId: currentVideo.id,
    position: pendingSourcePosition ?? (hasPreparedPlayback ? mediaPosition() : Number(currentVideo.progress?.position || 0)),
    autoPlay: pendingSourceAutoPlay ?? (hasPreparedPlayback ? (!els.video.paused && !els.video.ended) : true),
    deferProgress: progressDeferredUntilPlayback,
    passiveResume: passiveResumePosition !== null,
    muted: Boolean(els.video.muted),
    volume: Number(els.video.volume)
  };
}

async function restorePlaybackSnapshot(snapshot) {
  if (!snapshot?.videoId || !currentWork) return;
  const originalVideo = (currentWork.videos || []).find((item) => item.id === snapshot.videoId);
  const video = originalVideo || selectInitialVideo(currentWork);
  if (!video) return;
  if (Number.isFinite(snapshot.volume)) els.video.volume = snapshot.volume;
  els.video.muted = snapshot.muted;
  await playVideo(video, {
    autoPlay: snapshot.autoPlay,
    ...(originalVideo ? { resumePosition: snapshot.position, deferProgress: snapshot.deferProgress, passiveResume: snapshot.passiveResume } : {})
  });
}

function updateTagsButton() {
  els.correctTags.hidden = !canManageWebLibrary() || !currentWork
    || Boolean(currentWork.missingLocal || currentWork.galleryMedia || currentWork.diskUsage);
}

async function openCurrentLocalFolder() {
  if (!els.openFile || !currentVideo?.id || !isLocalFileOpenAvailable()) return;
  const originalText = els.openFile.textContent;
  els.openFile.disabled = true;
  els.openFile.textContent = "打开中";
  try {
    if (currentWork?.diskUsage) {
      await api("/api/disk-usage/open", {
        method: "POST",
        body: { action: "reveal", driveId: currentVideo.diskDrive || diskDrive, path: currentVideo.diskPath || diskPath }
      });
    } else {
      await api("/api/open-folder", { method: "POST", body: { videoId: currentVideo.id } });
    }
    els.openFile.textContent = "已打开";
    window.setTimeout(() => {
      els.openFile.textContent = originalText;
      els.openFile.disabled = false;
    }, 1200);
  } catch (error) {
    els.openFile.textContent = "打开失败";
    els.openFile.title = error.message || "打开失败";
    window.setTimeout(() => {
      els.openFile.textContent = originalText;
      els.openFile.disabled = false;
      updateOpenFileButton();
    }, 2000);
  }
}

function updateOpenFileButton() {
  if (!els.openFile) return;
  const available = isLocalFileOpenAvailable() && Boolean(currentVideo?.id);
  els.openFile.hidden = !available;
  els.openFile.disabled = !available;
  els.openFile.textContent = "打开文件夹";
  els.openFile.title = available ? formatLibraryPath(currentVideo.relativePath) : "";
}

function updateDeleteLocalButton() {
  if (!els.deleteLocal) return;
  const available = canManageWebLibrary() && currentWork && !currentWork.missingLocal && !currentWork.galleryMedia && !currentWork.diskUsage;
  els.deleteLocal.hidden = !available;
  els.deleteLocal.disabled = !available;
  els.deleteLocal.textContent = "删除本地文件";
  els.deleteLocal.title = available ? "删除这个作品的本地文件夹，并保留资料库记录" : "";
}

function updateCorrectActorButton() {
  if (!els.correctActor) return;
  const available = canManageWebLibrary() && currentWork && !currentWork.missingLocal && !currentWork.galleryMedia && !currentWork.diskUsage;
  els.correctActor.hidden = !available;
  els.correctActor.disabled = !available;
  els.correctActor.textContent = "订正演员";
  els.correctActor.title = available ? "按本地文件夹名订正这个作品的演员关联" : "";
}

function updateMoveToPersonButton() {
  if (!els.moveToPerson) return;
  const available = canManageWebLibrary() && currentWork && !currentWork.missingLocal && !currentWork.galleryMedia && !currentWork.diskUsage;
  els.moveToPerson.hidden = !available;
  els.moveToPerson.disabled = !available || moveRecoveryPending || moveActionPending;
  els.moveToPerson.textContent = moveLookupTimedOut ? "核对迁移" : pendingMoveJob?.status === "blocked" ? "迁移需处理"
    : pendingMoveJob?.status === "completed" ? "刷新作品资料" : pendingMoveJob?.id ? "恢复迁移"
    : pendingMoveRequest ? "核对迁移" : "迁移演员";
  els.moveToPerson.title = available
    ? moveRecoveryNotice || (pendingMoveJob?.id
      ? pendingMoveJob.status === "blocked" ? `任务 ${pendingMoveJob.id} 已阻断，需要人工检查` : `继续任务 ${pendingMoveJob.id}`
      : pendingMoveRequest ? "按原提交编号核对迁移结果" : "移动作品文件夹，并把作品分配给指定人物")
    : "";
}

function showMoveRecoveryNotice(message) {
  if (playbackSourceController || pendingSourcePosition !== null) {
    moveRecoveryNotice = message;
    updateMoveToPersonButton();
    return;
  }
  showNotice(message);
}

function parsePersonIdInput(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d+$/.test(text)) return text;
  try {
    const url = new URL(text, window.location.origin);
    const queryId = url.searchParams.get("personId") || url.searchParams.get("person");
    if (queryId && /^\d+$/.test(queryId)) return queryId;
  } catch {}
  const match = /(?:personId|person)=([0-9]+)/i.exec(text);
  return match ? match[1] : "";
}

function normalizePersonSearchText(value) {
  return String(value || "").normalize("NFKC").trim().toLocaleLowerCase();
}

function movePersonSearchValues(person) {
  return personMoveSearchValues(person);
}

function movePersonMatchScore(person, query) {
  const normalizedQuery = normalizePersonSearchText(query);
  if (!normalizedQuery) return Number.POSITIVE_INFINITY;
  const values = movePersonSearchValues(person);
  const id = normalizePersonSearchText(person?.id);
  if (id === normalizedQuery) return 0;
  const exactIndex = values.findIndex((value) => value === normalizedQuery);
  if (exactIndex >= 0) return exactIndex <= 2 ? 1 : 2;
  if (values.some((value) => value.startsWith(normalizedQuery))) return 3;
  if (values.some((value) => value.includes(normalizedQuery))) return 4;
  return Number.POSITIVE_INFINITY;
}

function searchMovePeople(people, query, limit = 10) {
  return (Array.isArray(people) ? people : [])
    .map((person) => ({ person, score: movePersonMatchScore(person, query) }))
    .filter((item) => Number.isFinite(item.score))
    .sort((left, right) => {
      if (left.score !== right.score) return left.score - right.score;
      const workDifference = Number(right.person.workCount || 0) - Number(left.person.workCount || 0);
      if (workDifference) return workDifference;
      return String(left.person.name || "").localeCompare(String(right.person.name || ""), "ja");
    })
    .slice(0, limit)
    .map((item) => item.person);
}

async function movePeopleForSearch() {
  const data = await api("/api/library");
  return Array.isArray(data.people) ? data.people : [];
}

function safeFolderName(value) {
  return String(value || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
    .replace(/[. ]+$/g, "")
    .trim()
    .slice(0, 120);
}

async function libraryRootsForMove() {
  const data = await api("/api/library/roots");
  const roots = Array.isArray(data.availableRoots) && data.availableRoots.length ? data.availableRoots : data.roots || [];
  return {
    roots,
    defaultRoot: data.defaultRoot || roots[0] || ""
  };
}

function closeMoveDialog(overlay, result, resolve) {
  overlay.remove();
  resolve(result || null);
}

async function openMovePersonDialog() {
  const [{ roots, defaultRoot }, movePeople] = await Promise.all([
    libraryRootsForMove(),
    movePeopleForSearch()
  ]);
  const vrMove = isVrWorkForMove(currentWork);
  const sourceRoot = workMoveSourceRoot(currentWork, roots);
  const selectedRoot = sourceRoot || defaultRoot;
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "player-move-backdrop";
    overlay.setAttribute("role", "presentation");

    const dialog = document.createElement("section");
    dialog.className = "player-move-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "迁移演员");

    const head = document.createElement("header");
    head.className = "player-move-head";
    const title = document.createElement("h2");
    title.textContent = "迁移演员";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "关闭";
    head.append(title, close);

    const body = document.createElement("div");
    body.className = "player-move-body";

    const tabs = document.createElement("div");
    tabs.className = "player-move-tabs";
    const existingTab = document.createElement("button");
    existingTab.type = "button";
    existingTab.textContent = "已有人物";
    const createTab = document.createElement("button");
    createTab.type = "button";
    createTab.textContent = "新建人物";
    tabs.append(existingTab, createTab);

    const existingPane = document.createElement("div");
    existingPane.className = "player-move-pane";
    const existingInput = document.createElement("input");
    existingInput.type = "text";
    existingInput.placeholder = "输入人物姓名，例如：皆瀬あかり";
    existingInput.autocomplete = "off";
    existingInput.setAttribute("role", "combobox");
    existingInput.setAttribute("aria-autocomplete", "list");
    existingInput.setAttribute("aria-controls", "playerMovePersonResults");
    const existingResults = document.createElement("div");
    existingResults.id = "playerMovePersonResults";
    existingResults.className = "player-move-results";
    existingResults.setAttribute("role", "listbox");
    const existingHint = document.createElement("div");
    existingHint.className = "player-move-empty";
    existingPane.append(createMoveField("搜索人物", existingInput), existingResults, existingHint);

    const createPane = document.createElement("div");
    createPane.className = "player-move-pane";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.placeholder = "若葉結希";
    const javdbInput = document.createElement("input");
    javdbInput.type = "url";
    javdbInput.placeholder = "https://javdb.com/actors/...";
    const rootSelect = document.createElement("select");
    for (const root of roots) {
      const option = document.createElement("option");
      option.value = root;
      option.textContent = formatLibraryPath(root);
      rootSelect.append(option);
    }
    rootSelect.value = selectedRoot;
    const folderInput = document.createElement("input");
    folderInput.type = "text";
    folderInput.placeholder = "若葉結希";
    let folderTouched = false;
    nameInput.addEventListener("input", () => {
      if (!folderTouched) folderInput.value = safeFolderName(nameInput.value);
    });
    folderInput.addEventListener("input", () => {
      folderTouched = true;
    });
    createPane.append(
      createMoveField("演员名", nameInput),
      createMoveField("JavDB actor", javdbInput),
      createMoveField("保存硬盘", rootSelect),
      createMoveField("文件夹名", folderInput)
    );

    const status = document.createElement("div");
    status.className = "player-move-status";

    const foot = document.createElement("footer");
    foot.className = "player-move-foot";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "取消";
    const submit = document.createElement("button");
    submit.type = "button";
    submit.className = "primary";
    submit.textContent = "迁移";
    foot.append(status, cancel, submit);

    let mode = "existing";
    let selectedExistingPerson = null;
    let visibleExistingPeople = [];
    const movePersonDetails = new Map();
    const movePersonDetailRequests = new Map();
    const exactExistingMatches = () => {
      const query = normalizePersonSearchText(existingInput.value);
      if (!query) return [];
      return movePeople.filter((person) => movePersonSearchValues(person).includes(query));
    };
    const resolvedMovePerson = (person) => movePersonDetails.get(String(person?.id || "")) || person;
    const loadMovePersonDetail = async (person) => {
      const id = String(person?.id || "");
      if (!id) return person;
      if (movePersonDetails.has(id)) return movePersonDetails.get(id);
      if (movePersonDetailRequests.has(id)) return movePersonDetailRequests.get(id);
      const request = api(`/api/people/${encodeURIComponent(id)}?limit=1`)
        .then((data) => {
          const detail = data.person || person;
          movePersonDetails.set(id, detail);
          return detail;
        })
        .finally(() => movePersonDetailRequests.delete(id));
      movePersonDetailRequests.set(id, request);
      return request;
    };
    const plannedExistingTarget = (person) => planWorkMoveTarget({
      work: currentWork,
      selectedPerson: resolvedMovePerson(person),
      people: movePeople,
      roots,
      defaultRoot: selectedRoot
    });
    const selectExistingPerson = async (person) => {
      selectedExistingPerson = person || null;
      if (selectedExistingPerson) existingInput.value = selectedExistingPerson.name || selectedExistingPerson.actorProfile?.displayName || selectedExistingPerson.id;
      renderExistingPeople();
      if (!selectedExistingPerson || !vrMove) return;
      try {
        const detail = await loadMovePersonDetail(selectedExistingPerson);
        if (String(selectedExistingPerson?.id || "") !== String(detail?.id || "")) return;
        selectedExistingPerson = detail;
        renderExistingPeople();
      } catch (error) {
        status.textContent = error.message || "读取人物目录失败";
      }
    };
    const renderExistingPeople = () => {
      const query = existingInput.value.trim();
      visibleExistingPeople = searchMovePeople(movePeople, query);
      const exactMatches = exactExistingMatches();
      if (exactMatches.length === 1) {
        selectedExistingPerson = resolvedMovePerson(exactMatches[0]);
        if (vrMove && !movePersonDetails.has(String(selectedExistingPerson.id)) && !movePersonDetailRequests.has(String(selectedExistingPerson.id))) {
          void loadMovePersonDetail(selectedExistingPerson).then((detail) => {
            if (String(selectedExistingPerson?.id || "") !== String(detail?.id || "")) return;
            selectedExistingPerson = detail;
            renderExistingPeople();
          }).catch((error) => {
            status.textContent = error.message || "读取人物目录失败";
          });
        }
      }
      else if (selectedExistingPerson && !visibleExistingPeople.some((person) => person.id === selectedExistingPerson.id)) selectedExistingPerson = null;

      existingResults.innerHTML = "";
      const renderedTargetKeys = new Set();
      for (const person of visibleExistingPeople) {
        const plannedTarget = plannedExistingTarget(person);
        if (!plannedTarget) continue;
        const targetKey = plannedTarget.mode === "existing"
          ? `person:${plannedTarget.personId}`
          : `create:${normalizePersonSearchText(plannedTarget.createPerson?.name)}`;
        if (renderedTargetKeys.has(targetKey)) continue;
        renderedTargetKeys.add(targetKey);
        const option = document.createElement("button");
        option.type = "button";
        option.className = "player-move-person-option";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", person.id === selectedExistingPerson?.id ? "true" : "false");
        option.classList.toggle("selected", person.id === selectedExistingPerson?.id);
        const name = document.createElement("strong");
        name.textContent = personMoveDisplayName(plannedTarget.person) || `人物 ${plannedTarget.personId}`;
        const meta = document.createElement("span");
        const workCount = Number(person.workCount || 0);
        const targetPath = formatLibraryPath(plannedTarget.person?.relativePath || plannedTarget.person?.sourcePaths?.[0] || "");
        meta.textContent = plannedTarget.unavailableReason
          ? plannedTarget.unavailableReason
          : plannedTarget.adjustedForVr
          ? ["复用已有 VR 目录", targetPath].filter(Boolean).join(" · ")
          : [targetPath, `${workCount} 部作品`].filter(Boolean).join(" · ");
        option.append(name, meta);
        option.addEventListener("click", () => void selectExistingPerson(person));
        existingResults.append(option);
      }

      existingResults.hidden = visibleExistingPeople.length === 0;
      existingHint.hidden = visibleExistingPeople.length > 0;
      existingHint.textContent = query ? "没有找到匹配人物，可切换到“新建人物”" : "输入姓名后，从候选人物中选择";
      existingInput.setAttribute("aria-expanded", visibleExistingPeople.length > 0 ? "true" : "false");
      if (mode === "existing") {
        submit.disabled = !selectedExistingPerson;
        const plannedTarget = selectedExistingPerson ? plannedExistingTarget(selectedExistingPerson) : null;
        status.textContent = plannedTarget?.unavailableReason
          ? plannedTarget.unavailableReason
          : plannedTarget
          ? `已选择：${personMoveDisplayName(plannedTarget.person)}${plannedTarget.adjustedForVr ? ` · ${formatLibraryPath(plannedTarget.targetDirectory)}` : ""}`
          : selectedExistingPerson ? "无法确定目标保存位置" : "";
        if (selectedExistingPerson && (!plannedTarget || plannedTarget.unavailableReason)) submit.disabled = true;
      }
    };
    const renderMode = () => {
      existingTab.classList.toggle("active", mode === "existing");
      createTab.classList.toggle("active", mode === "create");
      existingPane.hidden = mode !== "existing";
      createPane.hidden = mode !== "create";
      status.textContent = "";
      submit.disabled = false;
      if (mode === "existing") renderExistingPeople();
      window.setTimeout(() => (mode === "existing" ? existingInput : nameInput).focus(), 0);
    };
    existingInput.addEventListener("input", () => {
      selectedExistingPerson = null;
      renderExistingPeople();
    });
    existingTab.addEventListener("click", () => {
      mode = "existing";
      renderMode();
    });
    createTab.addEventListener("click", () => {
      mode = "create";
      renderMode();
    });

    close.addEventListener("click", () => closeMoveDialog(overlay, null, resolve));
    cancel.addEventListener("click", () => closeMoveDialog(overlay, null, resolve));
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) closeMoveDialog(overlay, null, resolve);
    });
    document.addEventListener("keydown", function onKey(event) {
      if (!overlay.isConnected) {
        document.removeEventListener("keydown", onKey);
        return;
      }
      if (event.key === "Escape") closeMoveDialog(overlay, null, resolve);
    });

    submit.addEventListener("click", async () => {
      status.textContent = "";
      if (mode === "existing") {
        let targetPerson = selectedExistingPerson;
        const personId = targetPerson?.id || parsePersonIdInput(existingInput.value);
        if (!personId) {
          status.textContent = existingInput.value.trim() ? "请从候选人物中选择" : "请输入人物姓名";
          return;
        }
        submit.disabled = true;
        try {
          if (!targetPerson) {
            targetPerson = movePeople.find((person) => String(person.id) === String(personId)) || null;
          }
          if (!targetPerson) {
            const data = await api(`/api/people/${encodeURIComponent(personId)}?limit=1`);
            targetPerson = data.person || null;
          }
          if (targetPerson && vrMove) targetPerson = await loadMovePersonDetail(targetPerson);
          const plannedTarget = plannedExistingTarget(targetPerson);
          if (!plannedTarget || plannedTarget.unavailableReason) {
            status.textContent = plannedTarget?.unavailableReason || "无法确定目标保存位置";
            submit.disabled = false;
            return;
          }
          closeMoveDialog(overlay, plannedTarget, resolve);
        } catch (error) {
          status.textContent = error.message || "读取目标人物失败";
          submit.disabled = false;
        }
        return;
      }

      const inputName = nameInput.value.trim();
      const name = inputName;
      const inputFolderName = folderInput.value || inputName;
      const folderName = safeFolderName(inputFolderName);
      if (!inputName) {
        status.textContent = "请填写演员名";
        return;
      }
      if (!rootSelect.value) {
        status.textContent = "请选择保存硬盘";
        return;
      }
      if (!folderName) {
        status.textContent = "文件夹名无效";
        return;
      }
      closeMoveDialog(
        overlay,
        {
          mode,
          createPerson: {
            name,
            displayName: name,
            javdbUrl: javdbInput.value.trim(),
            rootPath: rootSelect.value,
            folderName
          },
          person: {
            name,
            relativePath: `${rootSelect.value.replace(/[\\/]+$/, "")}/${folderName}`
          }
        },
        resolve
      );
    });

    body.append(tabs, existingPane, createPane);
    dialog.append(head, body, foot);
    overlay.append(dialog);
    document.body.append(overlay);
    renderMode();
  });
}

function createMoveField(labelText, control) {
  const label = document.createElement("label");
  label.className = "player-move-field";
  const text = document.createElement("span");
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

async function handleMoveAction() {
  if (moveActionPending || moveRecoveryPending || !canManageWebLibrary()) return;
  if (moveLookupTimedOut) return restoreMoveJobEntry();
  moveActionPending = true;
  els.moveToPerson.disabled = true;
  moveRecoveryNotice = "";
  try {
    if (pendingMoveJob?.id) await resumePendingMoveJob();
    else if (pendingMoveRequest) await recoverPendingMoveRequest();
    else await moveCurrentWorkToPerson();
  } catch (error) {
    if (error?.name !== "AbortError") showMoveRecoveryNotice(error.message || "迁移作品失败");
  } finally {
    moveActionPending = false;
    updateMoveToPersonButton();
  }
}

async function moveCurrentWorkToPerson() {
  if (!els.moveToPerson || !currentWork?.id || currentWork.missingLocal || !canManageWebLibrary()) return;
  const account = captureWebAccount();
  let target = null;
  try {
    target = await openMovePersonDialog();
  } catch (error) {
    showNotice(error.message || "打开迁移窗口失败");
    return;
  }
  if (!target) {
    return;
  }

  const pathText = formatLibraryPath(currentWork.relativePath || "");
  const targetPerson = target.person || null;
  const targetPath = formatLibraryPath(targetPerson?.relativePath || targetPerson?.sourcePaths?.[0] || "");
  const message = [
    "迁移这个作品到目标人物？",
    pathText,
    "",
    `目标人物：${targetPerson?.name || target.personId || target.createPerson?.name || ""}`,
    targetPath ? `目标文件夹：${targetPath}` : "",
    "",
    "会移动作品文件夹，并把这个作品分配给目标人物。"
  ].filter((line) => line !== "").join("\n");
  if (!window.confirm(message)) return;

  els.moveToPerson.textContent = "释放播放";
  stopCurrentPlayback();
  await delay(1800);
  const currentAccount = captureWebAccount();
  if (currentAccount.owner !== account.owner || currentAccount.revision !== account.revision) {
    throw new Error("账号已切换，请在当前账号中重新选择迁移目标。");
  }
  els.moveToPerson.textContent = "迁移中";
  const idempotencyKey = globalThis.crypto?.randomUUID?.() || `move-${workId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const body = target.mode === "create"
    ? { createPerson: target.createPerson, idempotencyKey }
    : { personId: target.personId, targetDirectory: target.targetDirectory || "", idempotencyKey };
  const request = { key: idempotencyKey, body, owner: account.owner };
  rememberMoveRequest(request);
  const data = await submitMoveRequest(request);
  const completedJob = await waitForWorkMoveJob(data.job);
  if (await applyCompletedMoveJob(completedJob)) {
    showNotice(`已迁移到：${targetPerson?.name || target.personId || target.createPerson?.name}`);
  }
}

async function submitMoveRequest(request) {
  if (captureWebAccount().owner !== request.owner) throw new Error("账号已切换，请返回原账号核对迁移。");
  try {
    const data = await api(`/api/works/${encodeURIComponent(workId)}/move-to-person`, { method: "POST", body: request.body });
    if (!validMoveJob(data?.job)) throw new Error("服务没有返回文件移动任务");
    return data;
  } catch (error) {
    if (validMoveJob(error.job)) return { job: error.job };
    const status = error.statusCode ?? error.status;
    if (error.code === "ACCOUNT_CHANGED") throw error;
    if (status >= 400 && status < 500 && status !== 408) {
      clearRememberedMoveRequest();
      throw error;
    }
    const job = await findMoveJobForWork(request.key);
    if (job) return { job };
    throw new Error("迁移提交结果尚未确认，请核对原请求。");
  }
}

async function recoverPendingMoveRequest() {
  const request = pendingMoveRequest;
  if (request.body && captureWebAccount().owner !== request.owner) throw new Error("账号已切换，请返回原账号核对迁移。");
  let job = await findMoveJobForWork(request.key);
  if (!job) {
    if (!request.body) {
      clearRememberedMoveRequest();
      showMoveRecoveryNotice("暂未查到原迁移任务，请重新选择目标后提交。");
      return;
    }
    if (!window.confirm("暂未查到迁移回执。使用原目标和原提交编号重试？")) return;
    job = (await submitMoveRequest(request)).job;
  }
  rememberMoveJob(job);
  if (job.status === "completed") {
    if (await applyCompletedMoveJob(job)) showMoveRecoveryNotice("迁移任务已完成");
  }
}

async function waitForWorkMoveJob(initialJob) {
  movePollController?.abort();
  const controller = new AbortController();
  movePollController = controller;
  let job = initialJob;
  const retryCleanupIfRequired = createWorkMoveCleanupRetryGuard((jobId) => retryWorkMoveJob(jobId, controller.signal));
  if (!job?.id) throw new Error("服务没有返回文件移动任务");
  rememberMoveJob(job);
  try {
    while (job.status !== "completed") {
      if (job.status === "blocked") {
        throw new Error(job.error || `迁移任务 ${job.id} 已阻断，需要人工检查后恢复`);
      }
      if (["rolled_back", "failed"].includes(job.status)) {
        throw new Error(job.error || "文件移动失败，原目录已保留");
      }
      if (workMoveCleanupRetryRequired(job)) {
        job = await retryCleanupIfRequired(job);
        controller.signal.throwIfAborted();
        rememberMoveJob(job);
        continue;
      }
      const percent = Math.max(0, Math.min(100, Math.round(Number(job.progress || 0) * 100)));
      els.moveToPerson.textContent = job.phase === "cleanup" ? "清理源目录" : percent > 0 ? `迁移中 ${percent}%` : "迁移中";
      await abortableDelay(500, controller.signal);
      const payload = await fetchWorkMoveJobWithBackoff({
        api,
        jobId: job.id,
        signal: controller.signal,
        wait: abortableDelay
      });
      controller.signal.throwIfAborted();
      job = requireMoveJob(payload?.job, job.id);
      rememberMoveJob(job);
    }
    return job;
  } finally {
    if (movePollController === controller) movePollController = null;
  }
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function rememberMoveJob(job) {
  if (!job?.id || !ACTIVE_MOVE_STORAGE_KEY) return;
  pendingMoveJob = job;
  try {
    window.localStorage.setItem(ACTIVE_MOVE_STORAGE_KEY, job.id);
  } catch {}
  updateMoveToPersonButton();
}

function moveRequestStorageKey(owner) {
  return `${ACTIVE_MOVE_REQUEST_STORAGE_KEY}.${encodeURIComponent(owner || "guest")}`;
}

function rememberMoveRequest(request) {
  pendingMoveRequest = request;
  try {
    window.localStorage.setItem(moveRequestStorageKey(request.owner), JSON.stringify(request.body));
  } catch {}
}

function clearRememberedMoveRequest() {
  const request = pendingMoveRequest;
  pendingMoveRequest = null;
  if (!request) return;
  try {
    window.localStorage.removeItem(request.body ? moveRequestStorageKey(request.owner) : ACTIVE_MOVE_REQUEST_STORAGE_KEY);
  } catch {}
}

function readRememberedMoveRequest() {
  try {
    const owner = captureWebAccount().owner;
    const body = JSON.parse(window.localStorage.getItem(moveRequestStorageKey(owner)) || "null");
    if (typeof body?.idempotencyKey === "string" && body.idempotencyKey && (body.personId || body.createPerson)) {
      return { key: body.idempotencyKey, body, owner };
    }
    const key = window.localStorage.getItem(ACTIVE_MOVE_REQUEST_STORAGE_KEY);
    return key ? { key } : null;
  } catch { return null; }
}

function clearRememberedMoveJob() {
  pendingMoveJob = null;
  if (ACTIVE_MOVE_STORAGE_KEY) {
    try {
      window.localStorage.removeItem(ACTIVE_MOVE_STORAGE_KEY);
    } catch {}
  }
  clearRememberedMoveRequest();
  updateMoveToPersonButton();
}

async function findMoveJobForWork(idempotencyKey = "", signal = undefined) {
  const suffix = idempotencyKey ? `?idempotencyKey=${encodeURIComponent(idempotencyKey)}` : "";
  const payload = await api(`/api/works/${encodeURIComponent(workId)}/move-job${suffix}`, { signal });
  if (payload?.job === null) return null;
  if (!validMoveJob(payload?.job)) throw new Error("未收到有效的迁移任务回执");
  return payload.job;
}

function validMoveJob(job) {
  return typeof job?.id === "string" && Boolean(job.id.trim()) && typeof job.status === "string" && Boolean(job.status)
    && (!job.workId || String(job.workId) === workId);
}

function requireMoveJob(job, jobId) {
  if (!validMoveJob(job) || job.id !== jobId) throw new Error("未收到有效的迁移任务回执");
  return job;
}

async function restoreMoveJobEntry() {
  if (!ACTIVE_MOVE_STORAGE_KEY || !canManageWebLibrary() || moveActionPending) return;
  const request = moveRecoveryRequests.begin();
  // Share one deadline across startup reads. Cleanup commands and polling
  // have their own owner and must never be restarted by this timer.
  const lookup = load => request.read(load, { timeoutMessage: "迁移状态读取超时，请重新核对" });
  movePollController?.abort();
  moveRecoveryPending = true;
  moveRecoveryNotice = "";
  updateMoveToPersonButton();
  let jobId = "";
  try {
    jobId = window.localStorage.getItem(ACTIVE_MOVE_STORAGE_KEY) || "";
  } catch {}
  pendingMoveRequest ||= readRememberedMoveRequest();
  try {
    let job = null;
    if (jobId) {
      try {
        const payload = await lookup(() => api(`/api/work-move-jobs/${encodeURIComponent(jobId)}`, { signal: request.signal }));
        if (!request.isCurrent()) return;
        job = requireMoveJob(payload?.job, jobId);
      } catch (error) {
        if (!request.isCurrent()) return;
        if (error?.statusCode !== 404) {
          pendingMoveJob ||= { id: jobId, workId, status: "unknown" };
          throw error;
        }
      }
    }
    const requestKey = pendingMoveRequest?.key || "";
    if (!job) job = await lookup(() => findMoveJobForWork(requestKey, request.signal));
    if (!request.isCurrent()) return;
    moveLookupTimedOut = false;
    if (!job) {
      // A successful early lookup can precede the original POST's commit.
      if (!requestKey) clearRememberedMoveJob();
      return;
    }
    rememberMoveJob(job);
    if (job.status === "completed") {
      await lookup(() => applyCompletedMoveJob(job, request.signal));
      return;
    }
    if (workMoveCleanupRetryRequired(job)) {
      const completed = await waitForWorkMoveJob(job);
      if (request.isCurrent() && await applyCompletedMoveJob(completed, request.signal) && request.isCurrent()) {
        showMoveRecoveryNotice("迁移任务已恢复并完成");
      }
    }
  } catch (error) {
    if (!request.isCurrent() || error?.name === "AbortError") return;
    if (request.signal.aborted && error?.name === "TimeoutError") {
      moveLookupTimedOut = true;
      moveRecoveryNotice = error.message;
      return;
    }
    if (error?.statusCode === 404 && !pendingMoveRequest) clearRememberedMoveJob();
    else {
      showMoveRecoveryNotice(error.message || "恢复迁移任务失败");
    }
  } finally {
    if (request.isCurrent()) {
      request.finish();
      moveRecoveryPending = false;
      updateMoveToPersonButton();
    }
  }
}

async function resumePendingMoveJob() {
  if (!pendingMoveJob?.id) return;
  els.moveToPerson.disabled = true;
  try {
    let job = pendingMoveJob;
    if (job.status === "blocked") {
      const payload = await api(`/api/work-move-jobs/${encodeURIComponent(job.id)}`);
      job = requireMoveJob(payload?.job, job.id);
      rememberMoveJob(job);
      if (job.status === "blocked") throw new Error(job.error || `迁移任务 ${job.id} 已阻断，需要人工检查`);
    }
    if (["rolled_back", "failed"].includes(job.status)) {
      job = await retryWorkMoveJob(job.id);
      rememberMoveJob(job);
    }
    const completed = await waitForWorkMoveJob(job);
    if (await applyCompletedMoveJob(completed)) showNotice("迁移任务已完成");
  } catch (error) {
    if (error?.name === "AbortError") return;
    showNotice(error.message || "恢复迁移任务失败");
    updateMoveToPersonButton();
  }
}

async function retryWorkMoveJob(jobId, signal = undefined) {
  const path = `/api/work-move-jobs/${encodeURIComponent(jobId)}`;
  const payload = await api(`${path}/retry`, { method: "POST", signal });
  signal?.throwIfAborted();
  const job = payload?.job || (await api(path, { signal }))?.job;
  return requireMoveJob(job, jobId);
}

async function applyCompletedMoveJob(job, signal) {
  if (!(await completedMoveReloader.reload(job, signal)) || signal?.aborted) return false;
  if (pendingMoveJob?.id === job.id) clearRememberedMoveJob();
  return true;
}

async function correctCurrentActorFromFolder() {
  if (!els.correctActor || !currentWork?.id || currentWork.missingLocal || !canManageWebLibrary()) return;
  const pathText = formatLibraryPath(currentWork.relativePath || "");
  const message = [
    "按本地文件夹订正演员？",
    pathText,
    "",
    "会把这个作品的演员关联替换成文件夹中的人物名，作品文件不会移动。"
  ].filter((line) => line !== "").join("\n");
  if (!window.confirm(message)) return;

  const originalText = els.correctActor.textContent;
  els.correctActor.disabled = true;
  els.correctActor.textContent = "订正中";
  try {
    const data = await api(`/api/works/${encodeURIComponent(currentWork.id)}/correct-actor-from-folder`, { method: "POST" });
    if (data.work) {
      currentWork = data.work;
      currentVideo = (currentWork.videos || []).find((video) => video.id === currentVideo?.id) || currentVideo;
      document.title = `${currentWork.title} - FanHao`;
      els.title.textContent = currentWork.title;
      renderFiles(currentWork);
      renderMeta(currentWork);
      updateTagsButton();
      updateDeleteLocalButton();
      updateCorrectActorButton();
      updateMoveToPersonButton();
    }
    showNotice(`演员已订正为：${data.actorName || data.person?.name || "文件夹人物"}`);
    window.setTimeout(() => {
      if (currentVideo) {
        els.notice.hidden = true;
        els.video.hidden = false;
      }
    }, 1800);
  } catch (error) {
    els.correctActor.textContent = "订正失败";
    els.correctActor.title = error.message || "订正失败";
    showNotice(error.message || "订正演员失败");
    window.setTimeout(() => {
      els.correctActor.textContent = originalText;
      els.correctActor.disabled = false;
      updateCorrectActorButton();
    }, 2200);
  }
}

async function deleteCurrentLocalFiles() {
  if (!els.deleteLocal || !currentWork?.id || currentWork.missingLocal || currentWork.galleryMedia || currentWork.diskUsage || !canManageWebLibrary()) return;
  const title = currentWork.title || currentWork.directoryName || currentWork.id;
  const pathText = formatLibraryPath(currentWork.relativePath || "");
  const message = [
    `确认删除这个作品的本地文件夹？`,
    title,
    pathText,
    "",
    "数据库资料会保留，删除后会显示为未下载。"
  ].filter((line) => line !== "").join("\n");
  if (!window.confirm(message)) return;

  stopCurrentPlayback();
  await delay(700);
  const originalText = els.deleteLocal.textContent;
  els.deleteLocal.disabled = true;
  els.deleteLocal.textContent = "删除中";
  try {
    const data = await api(`/api/works/${encodeURIComponent(currentWork.id)}/local-files/delete`, { method: "POST" });
    currentWork = data.work || { ...currentWork, missingLocal: true, videos: [], images: [], infos: [] };
    currentVideo = null;
    document.title = `${currentWork.title || title} - FanHao`;
    els.title.textContent = currentWork.title || title;
    renderFiles(currentWork);
    renderMeta(currentWork);
    updateTagsButton();
    updateOpenFileButton();
    updateDeleteLocalButton();
    const removedEmpty = Array.isArray(data.emptyRemovedPaths) && data.emptyRemovedPaths.length
      ? `，已清理 ${data.emptyRemovedPaths.length} 个空文件夹`
      : "";
    showNotice(`本地文件已删除${removedEmpty}，这个作品现在是未下载状态`);
  } catch (error) {
    els.deleteLocal.textContent = "删除失败";
    els.deleteLocal.title = error.message || "删除失败";
    showNotice(error.message || "删除本地文件失败");
    window.setTimeout(() => {
      els.deleteLocal.textContent = originalText;
      els.deleteLocal.disabled = false;
      updateDeleteLocalButton();
    }, 2200);
  }
}

function stopCurrentPlayback() {
  timeLinkControl.invalidate();
  timeJumpControl.invalidate();
  bookmarks.setAvailable(false);
  pendingLinkStart = null;
  pendingSeekProgress = null;
  playInfoRequests.cancel();
  resetPlaybackSource();
  subtitleControls.reset();
  stopProgressTimer();
  currentVideo = null;
  currentPlayInfo = null;
  playbackOffset = 0;
  isSeeking = false;
  streamNeedsActivation = false;
  setStreamPending(false);
  try {
    els.video.pause();
    els.video.srcObject = null;
    els.video.removeAttribute("src");
    els.video.querySelectorAll("source").forEach((source) => source.remove());
    els.video.load();
  } catch {
    // Nothing to do if the browser already released the media element.
  }
  els.video.hidden = true;
  hidePlaybackControls();
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isLocalFileOpenAvailable() {
  return canManageWebLibrary() && isTrustedNetworkFeatureAvailable();
}

function showNotice(message, { retry = false, busy = false } = {}) {
  els.noticeMessage.textContent = message;
  els.retrySource.hidden = !retry;
  if (busy && retry) els.retrySource.setAttribute("aria-disabled", "true");
  else els.retrySource.removeAttribute("aria-disabled");
  els.notice.hidden = false;
  els.video.hidden = true;
  bookmarks.setAvailable(false);
  if (els.playbackRate) els.playbackRate.hidden = true;
  hidePlaybackControls();
}

function startProgressTimer() {
  progressTimer = window.setInterval(reportProgress, 5000);
}

function stopProgressTimer() {
  if (!progressTimer) return;
  window.clearInterval(progressTimer);
  progressTimer = null;
}

function playbackProgressScope(videoId) {
  let account;
  try { account = captureWebAccount(); } catch { return null; }
  return JSON.stringify([account.owner, account.revision, currentWork?.id || "", videoId]);
}

function reportProgress(positionOverride = null, options = {}) {
  if (subtitlePreview || progressDeferredUntilPlayback) return;
  const duration = mediaDuration();
  if (!currentVideo || !currentPlayInfo || !playbackSourceController || !els.video || !duration || currentWork?.diskUsage) return;
  const flushingUnreadySeek = positionOverride == null && els.video.readyState < 1;
  if (flushingUnreadySeek) {
    if (!options.force || !pendingSeekProgress || pendingSourcePosition !== pendingSeekProgress.position) return;
    positionOverride = pendingSeekProgress.position;
  }
  if (els.video.readyState < 1 && (currentPlayInfo.mode || "direct") === "direct" && positionOverride > duration) return;
  const now = performance.now();
  if (!options.force && now - lastProgressReport < 1000) return;
  const videoId = currentVideo.id;
  const progressScope = playbackProgressScope(videoId);
  if (!progressScope) return;
  const body = {
    workId: currentWork?.id || "",
    position: positionOverride == null ? mediaPosition() : clampSeekTime(positionOverride),
    duration
  };
  // Autoplay can be denied after metadata has already restored the old frame.
  // Never let a timer, a visibility change or a file switch claim that frame.
  if (passiveResumePosition !== null && !options.explicitSeek && replayedSource !== playbackSourceController
    && Math.abs(body.position - passiveResumePosition) < 0.001) {
    // A save from before the file switch may finish after this return.
    // Check its receipt now, retaining retries for an unconfirmed position.
    const restored = sessionResumeCheckpoints.get(progressScope);
    if (!restored || (restored.confirmed && restored.duration === duration)) return;
    lastProgressCheckpoint = restored;
  }
  passiveResumePosition = null;
  if (flushingUnreadySeek && pendingSeekProgress.scope !== progressScope) return;
  if (options.explicitSeek) pendingSeekProgress = { scope: progressScope, position: body.position };
  const pendingSeek = pendingSeekProgress?.scope === progressScope ? pendingSeekProgress : null;
  const replaying = replayedSource === playbackSourceController;
  if (replaying) replayedSource = null;
  // A deliberate zero must keep its reset flag until it is acknowledged or playback moves on.
  if (body.position === 0 && (options.resetAtStart || replaying)) pendingProgressResets.set(progressScope, {});
  if (body.position > 0) pendingProgressResets.delete(progressScope);
  const reset = body.position === 0 ? pendingProgressResets.get(progressScope) ?? null : null;
  if (reset) body.resetAtStart = true;
  // A paused tab must not overwrite a newer device's progress. Retries and
  // teardown copies share a receipt, but a new seek owns its own checkpoint.
  let checkpoint = lastProgressCheckpoint;
  if (options.explicitSeek || replaying || checkpoint?.scope !== progressScope || checkpoint.reset !== reset
      || checkpoint.position !== body.position || checkpoint.duration !== body.duration) {
    checkpoint = { scope: progressScope, position: body.position, duration: body.duration, reset, confirmed: false, inFlight: 0 };
    lastProgressCheckpoint = checkpoint;
  } else if (checkpoint.confirmed) return;
  if (options.skipPending && checkpoint.inFlight) return;
  if (options.keepalive && lastKeepaliveProgress?.source === playbackSourceController
      && lastKeepaliveProgress.checkpoint === checkpoint && now - lastKeepaliveProgress.at < 1000) return;
  lastProgressReport = now;
  const attempt = options.keepalive ? { source: playbackSourceController, checkpoint, at: now } : null;
  if (attempt) lastKeepaliveProgress = attempt;
  // Use the same eligible checkpoint on an immediate return to this file.
  if (body.position > 0 || body.resetAtStart) sessionResumeCheckpoints.set(progressScope, checkpoint);
  const gallery = currentWork?.galleryMedia === true;
  body.progressOrder = { sessionId: progressSessionId, sequence: ++progressSequence };
  // Identify copies before the server reads the body. A deliberate seek
  // makes a fresh checkpoint even when it lands on exactly the same frame.
  checkpoint.firstSequence ??= body.progressOrder.sequence;
  checkpoint.inFlight += 1;
  api(`/api/progress/${encodeURIComponent(videoId)}`, {
    method: "POST",
    headers: { "X-FanHao-Progress-Checkpoint": progressSessionId + ":" + checkpoint.firstSequence },
    ...(options.keepalive ? { keepalive: true } : {}),
    body
  }).then(({ ok, progress, progressSuperseded }) => {
    if (ok !== true || progress?.videoId !== videoId || progress.duration !== body.duration) return;
    if (progressSuperseded === true) {
      // A newer document has already saved this work. Settle only the
      // superseded checkpoint so an idle retry cannot take it back.
      const sameWork = gallery ? mediaId === videoId && body.workId === videoId && progress.workId === null
        : body.workId && progress.workId === body.workId;
      if (!sameWork || !Number.isFinite(progress.position)
          || progress.position < 0 || progress.position > progress.duration) return;
    } else if (progress.position !== body.position) return;
    checkpoint.confirmed = true;
    if (pendingSeek && pendingSeekProgress === pendingSeek) pendingSeekProgress = null;
    if (reset && pendingProgressResets.get(progressScope) === reset) {
      pendingProgressResets.delete(progressScope);
      checkpoint.reset = null;
    }
    if (progressSuperseded !== true && workId && !mediaId && body.workId === workId && progress.workId === workId) {
      publishWatchHistoryChange(captureWebAccount());
    }
  }).catch(() => {
    if (attempt && lastKeepaliveProgress === attempt) lastKeepaliveProgress = null;
  }).finally(() => {
    checkpoint.inFlight -= 1;
  });
}

function flushPlaybackProgress() {
  reportProgress(null, { force: true, keepalive: true });
}

function formatLibraryPath(value) {
  return String(value || "").replaceAll("\\", "/");
}

function formatFileSize(bytes) {
  let value = Math.max(0, Number(bytes) || 0);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`;
}

await load();
