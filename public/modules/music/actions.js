// 音乐模块编排层（应用逻辑的唯一归属）。
// 视图层只调用这里暴露的方法；这里读取/写入 state.music、调用 api 与 player，
// 并通过 view 接口触发视图更新。不持有任何 DOM 渲染状态。
//
// 依赖（全部由组合根注入，单向）：
//   state    宿主全局状态（含 .music 与 .activeView）
//   api      createMusicApi(...) 返回的命名方法集合
//   player   createMusicPlayer(...) 返回的播放引擎
//   view     组合根提供的视图更新回调（refresh / 局部刷新 / loading 状态等）
//   router   路由写入 { push, replace, overrides }
//   showError 错误展示回调

import { ensureMusicState } from "./state.js";
import { newPlaylistCreationKey } from "./api.js";
import { isLocalTrackSearch } from "./list-search.js";
import { collapseDuplicateTracks, createDuplicateTrackAccumulator, compactTrack, normalizePlaybackSpeed, nextRepeat } from "./format.js";
import {
  writeLastTrackPreference,
  capturePlaybackPreference,
  readMusicQueuePreference,
  readPendingPlaylistCreations,
  updatePendingPlaylistCreation,
  fingerprintM3uSource,
  writeMusicQueuePreference,
  writeVolumePreference,
  writePlaybackSpeedPreference,
  writeRepeatPreference,
  writeShufflePreference
} from "./prefs.js?v=20261212-music-restore-01";
import {
  MUSIC_PAGE_LIMIT,
  MUSIC_ARTIST_PAGE_LIMIT,
  MUSIC_ALBUM_PAGE_LIMIT,
  MUSIC_PLAYLIST_TRACK_LIMIT
} from "./constants.js";
import { createMusicProgressWriter } from "./music-progress-writer.js?v=20261004-music-progress-01";
import { createMusicProgressSession, createMusicPlayedReport, createMusicResumePositions, musicProgressBody } from "./progress-session.js?v=20261202-music-progress-resume-01";
import { captureWebAccount } from "../../platform/accounts/session-context.js";

const PLAYLIST_BATCH_TIMEOUT_MS = 25000;

function validTrackDetail(track, trackId) {
  if (track?.id !== trackId || typeof track.streamUrl !== "string" || !track.streamUrl.trim()) return false;
  try {
    const { pathname } = new URL(track.streamUrl, window.location.href);
    // Only the library's own stream route embeds a track ID in the path.
    const prefix = "/media/music/";
    return !pathname.startsWith(prefix) || decodeURIComponent(pathname.slice(prefix.length)) === trackId;
  } catch { return false; }
}

function validMusicRows(rows, rawSearch = false) {
  if (!Array.isArray(rows)) return false;
  // Search counts even null or unidentifiable entries toward the next
  // offset. The duplicate accumulator omits those slots from visible rows.
  if (rawSearch) return true;
  return rows.every(row => (typeof row?.id === "string" && row.id.length > 0) || Number.isFinite(row?.id));
}

function sameCatalogueVersion(previous, current) {
  const before = previous?.catalogueRevision, after = current?.catalogueRevision;
  if ((typeof before === "string" && before) || (typeof after === "string" && after)) return before === after;
  const previousScan = previous?.summary?.scannedAt, currentScan = current?.summary?.scannedAt;
  if (typeof previousScan === "string" && previousScan && typeof currentScan === "string" && currentScan) return previousScan === currentScan;
  return null;
}

export function createMusicActions({ state, api, player, view, router, showError }) {
  let musicLoadGeneration = 0;
  let musicLoadController = null;
  let musicLoadRequest = null;
  let lastAcceptedListRead = null;
  let displayedListSelection = "";
  let musicListFailure = null;
  let searchDuplicateSession = null;
  let idleQueueAccount = null;
  let queuePlaylistId = null;
  let queueEditRevision = 0;
  let queueOrderFailure = null;
  let trackOpenGeneration = 0;
  let trackOpenController = null;
  let trackOpenAutoplay = false;
  let trackOpenRestoreOwner = null;
  let trackOpenRequest = null;
  let navigationGeneration = 0;
  let foregroundGeneration = 0;
  let requestStatusOwner = null;
  const sideListRequests = { playlists: null, smartPlaylists: null };
  const sideListGenerations = { playlists: 0, smartPlaylists: 0 };
  let restoreAttemptKey = "";
  let playReportSession = 0;
  let lastProgressSavedAt = 0;
  let progressSession = null;
  let playedReport = null;
  let progressClockRequest = null;
  let progressHidden = null;
  let progressClaimRequired = false;
  let playlistDialogReturnFocus = null;
  const creatingPlaylists = new Set();
  let playlistReceiptRead = null;
  let playlistReceiptNotice = null;
  let playlistMutationRevision = 0;
  const pendingM3uImports = new Map();
  const playlistOrderWrites = new Map();
  const playlistOrderCapacity = 8;
  const ratingWrites = new Map();
  let ratingErrorStatus = null;
  let latestRatingUiIntent = null;
  let ratingFeedbackSequence = 0;
  const favoriteWrites = new Map();
  let favoriteFeedbackSequence = 0;
  let latestFavoriteFailureId = 0;
  let favoriteFailure = null;

  const music = () => state.music;
  const resumePositions = createMusicResumePositions();
  const progressWriter = createMusicProgressWriter({
    async send(record, played) {
      checkProgressAccount(record);
      const result = await api.setProgress(record.trackId, musicProgressBody(record, played));
      resumePositions.confirm(record, result);
      lastProgressSavedAt = Date.now();
      return result;
    },
    async sendKeepalive(record, played) {
      checkProgressAccount(record);
      const result = await api.setProgressKeepalive?.(record.trackId, musicProgressBody(record, played));
      resumePositions.confirm(record, result);
      return result;
    },
    onError(error, record) {
      if (error?.code === "MUSIC_PROGRESS_SESSION_EXPIRED" && record) {
        resumePositions.expire(record);
        // An old document's expiry receipt can arrive after it becomes visible.
        // Only an explicit play or seek may reclaim such a session.
        if (!progressClaimRequired && record.trackId === music().current?.id && record.progressSessionId === progressSession?.id) void refreshProgressClock();
      } else if (["MUSIC_PROGRESS_QUEUE_FULL", "MUSIC_PLAYED_QUEUE_FULL", "MUSIC_PROGRESS_KEEPALIVE_FULL", "MUSIC_PROGRESS_CAPACITY"].includes(error?.code)) {
        showError(error);
      }
    },
    onPlayed(record) {
      if (record.session === playReportSession && music().current?.id === record.trackId) {
        music().playReportedTrackId = record.trackId;
      }
    }
  });

  // Navigation owns pending reads only. Playback and progress writes keep their
  // existing lifetime when the user leaves a reader or changes the route.
  function cancelPendingRequests() {
    cancelPlaylistCreationReceiptRead();
    view.cancelNavigationTimers?.();
    view.cancelTrackSelection?.();
    musicListFailure = null;
    favoriteFailure = null;
    ratingErrorStatus = null;
    clearQueueOrderFailure();
    searchDuplicateSession = null;
    navigationGeneration += 1;
    foregroundGeneration += 1;
    musicLoadGeneration += 1;
    trackOpenGeneration += 1;
    const hadList = Boolean(musicLoadController);
    const hadTrack = Boolean(trackOpenController);
    musicLoadController?.abort();
    trackOpenController?.abort();
    for (const kind of Object.keys(sideListRequests)) {
      sideListGenerations[kind] += 1;
      sideListRequests[kind]?.controller.abort();
      sideListRequests[kind] = null;
    }
    musicLoadController = null;
    musicLoadRequest = null;
    lastAcceptedListRead = null;
    if (trackOpenRestoreOwner) restoreAttemptKey = "";
    releaseTrackOpen();
    if (state.music) {
      if (music().playlistDialogBatch) clearPlaylistDialogState();
      if (hadList) {
        music().loading = false;
        music().loadingMore = false;
        view.setMusicListLoadingState(false);
      }
      if (hadTrack) {
        music().openingTrackId = "";
        view.setTrackOpeningState("");
      }
      if (requestStatusOwner && music().status === requestStatusOwner.status) music().status = "";
    }
    requestStatusOwner = null;
    view.syncFavoriteFeedback?.();
    return navigationGeneration;
  }

  function beginNavigation() {
    return cancelPendingRequests();
  }

  function isNavigationCurrent(token) {
    return token === navigationGeneration;
  }

  function setRequestStatus(owner, status) {
    owner.status = status;
    requestStatusOwner = owner;
    music().status = status;
  }

  function settleRequestStatus(owner, status) {
    if (requestStatusOwner !== owner || music().status !== owner.status) return;
    music().status = status;
    requestStatusOwner = null;
  }

  function listSelectionKey() {
    return JSON.stringify([
      music().mode, musicListParams().toString(), music().artistSort,
      music().albumSort, music().letter, music().activePlaylistId, music().activeSmartPlaylistId
    ]);
  }

  function listOffset(artistMode, albumMode) {
    return artistMode ? music().data?.artists?.length || 0
      : albumMode ? music().data?.albums?.length || 0
        : music().data?.rawLoaded ?? music().data?.tracks?.length ?? 0;
  }

  function collapseSearchPage(request, previousRawTracks, incomingTracks, mergedRawTracks) {
    let account;
    try { account = captureWebAccount(); } catch {
      searchDuplicateSession = null;
      return collapseDuplicateTracks(mergedRawTracks);
    }
    const data = music().data, session = searchDuplicateSession;
    const reusable = session && session.data === data && session.raw === previousRawTracks
      && session.tracks === data?.tracks && session.rawLength === previousRawTracks.length
      && session.selection === request.selection && session.navigation === request.navigation
      && session.account.owner === account.owner && session.account.revision === account.revision;
    const next = reusable ? session : {
      accumulator: createDuplicateTrackAccumulator(), selection: request.selection,
      navigation: request.navigation, account
    };
    let tracks;
    try {
      tracks = next.accumulator.append(reusable ? incomingTracks : mergedRawTracks);
    } catch (error) {
      searchDuplicateSession = null;
      throw error;
    }
    searchDuplicateSession = next;
    return tracks;
  }

  function ownsMusicLoad(request) {
    return musicLoadRequest === request && request.generation === musicLoadGeneration
      && request.navigation === navigationGeneration && !request.controller.signal.aborted;
  }

  function isMusicLoadCurrent(request) {
    return ownsMusicLoad(request) && request.selection === listSelectionKey()
      && (!request.append || request.offset === listOffset(request.artistMode, request.albumMode));
  }

  function isForegroundCurrent(request) {
    return request.navigation === navigationGeneration && request.foreground === foregroundGeneration;
  }

  function releaseTrackOpen() {
    trackOpenController = null;
    trackOpenAutoplay = false;
    trackOpenRestoreOwner = null;
    trackOpenRequest = null;
  }

  function cancelTrackRequest() {
    trackOpenGeneration += 1;
    if (trackOpenRestoreOwner) restoreAttemptKey = "";
    if (!trackOpenController) return;
    trackOpenController.abort();
    releaseTrackOpen();
    music().openingTrackId = "";
    view.setTrackOpeningState("");
    if (requestStatusOwner?.kind === "track") settleRequestStatus(requestStatusOwner, "");
  }

  // ---------- 列表加载 ----------
  function getListReadFailure() {
    const failure = musicListFailure;
    if (!failure || state.activeView !== "music" || failure.navigation !== navigationGeneration
        || failure.generation !== musicLoadGeneration || failure.selection !== listSelectionKey()) return null;
    let account;
    try { account = captureWebAccount(); } catch { return null; }
    return account.owner === failure.account.owner && account.revision === failure.account.revision ? failure : null;
  }

  function retryListRead(failure) {
    if (getListReadFailure() !== failure) return null;
    beginNavigation();
    const pending = loadMusic({ replaceRoute: true, keepCurrent: true, restoreLast: failure.restoreLast, retryFailure: failure });
    const owner = { navigation: navigationGeneration, generation: musicLoadGeneration, foreground: foregroundGeneration, selection: listSelectionKey(), account: captureWebAccount() };
    return { pending, isCurrent: () => {
      let account;
      try { account = captureWebAccount(); } catch { return false; }
      return state.activeView === "music" && owner.navigation === navigationGeneration && owner.generation === musicLoadGeneration
        && owner.foreground === foregroundGeneration && owner.selection === listSelectionKey()
        && account.owner === owner.account.owner && account.revision === owner.account.revision;
    } };
  }

  function isListReplacementPending() {
    return Boolean(musicLoadRequest?.replacing && isMusicLoadCurrent(musicLoadRequest));
  }

  function loadMusic(options = {}) {
    ensureMusicState(state);
    const artistMode = music().mode === "artists";
    const albumMode = music().mode === "albums";
    const selection = listSelectionKey();
    const more = options.append && (music().mode === "library" || music().mode === "smart" || artistMode || albumMode);
    // A song error can redraw the old rows under the new controls. Their
    // offset must never interrupt the first page or carry into another query.
    if (more && (getListReadFailure() || isListReplacementPending())) {
      return Promise.resolve(null);
    }
    const append = Boolean(more && (!displayedListSelection || displayedListSelection === selection));
    if (!append) {
      searchDuplicateSession = null;
      musicListFailure = null;
    }
    const offset = append ? listOffset(artistMode, albumMode) : 0;
    if (append && musicLoadRequest?.append && isMusicLoadCurrent(musicLoadRequest)
      && musicLoadRequest.selection === selection && musicLoadRequest.offset === offset) {
      return musicLoadRequest.promise;
    }
    if (!options.keepCurrent && !options.background && !append) {
      foregroundGeneration += 1;
      cancelTrackRequest();
    }
    const appendScrollTop = append ? Math.max(0, Number(document.querySelector(".music-track-panel")?.scrollTop || 0)) : 0;
    const generation = ++musicLoadGeneration;
    if (trackOpenRestoreOwner && trackOpenRestoreOwner === musicLoadRequest) cancelTrackRequest();
    musicLoadController?.abort();
    const controller = new AbortController();
    musicLoadController = controller;
    const request = {
      controller, generation, selection, offset, append, artistMode, albumMode,
      // Pagination can supersede a refresh of the displayed selection, e.g.
      // a rating update. A retry or a new filter needs its own first page.
      replacing: !append && (Boolean(options.retryFailure) || displayedListSelection !== selection),
      searching: music().mode === "library" && Boolean(music().query),
      background: Boolean(options.background), account: captureWebAccount(),
      navigation: navigationGeneration, foreground: foregroundGeneration
    };
    musicLoadRequest = request;
    const feedback = options.preserveFavoriteFailure;
    if (feedback && favoriteFailure === feedback && feedback.generation === generation - 1
        && isFavoriteContextCurrent(feedback)) {
      // An older confirmed favorite still maintains list membership. That
      // read is not a new user intent which may dismiss a newer save failure.
      favoriteFailure = { ...feedback, generation };
      request.preservedFavoriteFailure = favoriteFailure;
    }
    const ratingFeedback = options.preserveRatingFailure;
    if (ratingFeedback && ratingErrorStatus === ratingFeedback && ratingFeedback.generation === generation - 1
        && isRatingContextCurrent(ratingFeedback)) {
      ratingErrorStatus = { ...ratingFeedback, generation };
      request.preservedRatingFailure = ratingErrorStatus;
    }
    request.promise = performMusicLoad(request, options, appendScrollTop);
    return request.promise;
  }

  function musicCataloguePages(request) {
    if (music().mode === "smart" && music().activeSmartPlaylistId) {
      const { activeSmartPlaylistId: id, query = "" } = music();
      const { signal } = request.controller;
      return { field: "tracks", pageSize: MUSIC_PAGE_LIMIT, async read(offset, limit = MUSIC_PAGE_LIMIT) {
        const params = new URLSearchParams({ limit: String(limit) });
        if (offset !== null) params.set("offset", String(offset));
        if (query) {
          params.set("smart", id);
          params.set("q", query);
        }
        const page = query ? await api.getTracks(params, signal) : await api.getSmartPlaylist(id, params, signal);
        if (page?.smartPlaylist?.id !== id || (page.smartId !== undefined && page.smartId !== id)
            || (page.query !== undefined && page.query !== query.trim())
            || (page.offset != null && page.offset !== (offset ?? 0))) {
          throw new Error("无法确认当前智能歌单，请重试");
        }
        return page;
      } };
    }
    if (!request.artistMode && !request.albumMode && music().mode !== "library") return null;
    const { artistMode, albumMode, controller } = request;
    const field = artistMode ? "artists" : albumMode ? "albums" : "tracks";
    const method = artistMode ? "getArtists" : albumMode ? "getAlbums" : "getTracks";
    const pageSize = artistMode ? MUSIC_ARTIST_PAGE_LIMIT : albumMode ? MUSIC_ALBUM_PAGE_LIMIT : MUSIC_PAGE_LIMIT;
    const params = field === "tracks" ? musicListParams() : new URLSearchParams();
    if (field !== "tracks") {
      params.set("sort", artistMode ? music().artistSort : music().albumSort);
      if (music().query) params.set("q", music().query);
      if (music().language && music().language !== "all") params.set("language", music().language);
      if (music().letter) params.set("letter", music().letter);
    }
    return { field, pageSize, read(offset, limit = pageSize) {
      const query = new URLSearchParams(params);
      query.set("limit", String(limit));
      if (offset !== null) query.set("offset", String(offset));
      return api[method](query, controller.signal);
    } };
  }

  async function reloadMusicCataloguePrefix(request, catalogue) {
    const targetOffset = request.offset + catalogue.pageSize;
    // Never publish a partial prefix or mix two catalogue or track-state revisions.
    for (let attempt = 0; attempt < 3; attempt++) {
      const rows = [];
      let first = null;
      for (let offset = 0; offset < targetOffset;) {
        if (!isMusicLoadCurrent(request)) return null;
        const limit = Math.min(catalogue.pageSize, targetOffset - offset);
        const page = await catalogue.read(offset || null, limit);
        if (!isMusicLoadCurrent(request)) return null;
        const sameVersion = sameCatalogueVersion(first || page, page);
        if (sameVersion === false) break;
        const items = page?.[catalogue.field];
        if (sameVersion !== true || !validMusicRows(items, request.searching) || items.length > limit || typeof page.hasMore !== "boolean"
          || (page.offset != null && page.offset !== offset) || (!items.length && page.hasMore)) {
          throw new Error("无法完整刷新音乐库列表，请重试");
        }
        first ||= page;
        rows.push(...items);
        offset += items.length;
        if (!page.hasMore || offset >= targetOffset) return { ...page, offset: 0, [catalogue.field]: rows };
      }
    }
    throw new Error("音乐库列表正在变化，请重试");
  }

  async function performMusicLoad(request, options, appendScrollTop) {
    const { controller, append, artistMode, albumMode, background } = request;
    const signal = controller.signal;
    const deferSideLists = !append && !background
      && (artistMode || albumMode || ["home", "library"].includes(music().mode));
    if (background) {
      const hadLoading = music().loading || music().loadingMore;
      music().loading = false;
      music().loadingMore = false;
      if (hadLoading) view.setMusicListLoadingState(false);
    } else {
      music().loading = !append;
      music().loadingMore = append;
      if (!trackOpenController && (!request.preservedFavoriteFailure || getFavoriteFailure() !== request.preservedFavoriteFailure)
          && (!request.preservedRatingFailure || getRatingFailure() !== request.preservedRatingFailure)) {
        setRequestStatus(request, append ? "正在加载更多" : "正在读取音乐库");
      }
      view.setMusicListLoadingState(true, { append });
    }
    const readSideLists = () => Promise.all([
      sideListCacheFresh(music().playlistsLoadedAt) ? Promise.resolve() : loadPlaylists(signal, request),
      sideListCacheFresh(music().smartPlaylistsLoadedAt) ? Promise.resolve() : loadSmartPlaylists(signal, request)
    ]);
    // The local server also computes smart playlist totals synchronously.
    // Starting it before the catalog can block the tracks response itself.
    const listsPromise = append || deferSideLists ? null : readSideLists();
    let data, readPage, rebased = false;
    try {
      const catalogue = musicCataloguePages(request);
      if (catalogue) {
        readPage = () => catalogue.read(append ? request.offset : null);
        data = await readPage();
        if (append && isMusicLoadCurrent(request) && sameCatalogueVersion(music().data, data) === false) {
          data = await reloadMusicCataloguePrefix(request, catalogue);
          if (!data) { finishMusicLoad(request); return; }
          rebased = true;
        }
      } else if (music().mode === "history") {
        data = await api.getHistory(MUSIC_PAGE_LIMIT, signal);
      } else if (music().mode === "playlist" && music().activePlaylistId) {
        data = await api.getPlaylist(music().activePlaylistId, signal);
      } else if (music().mode === "report") {
        data = await api.getReport(signal);
      } else if (music().mode === "home") {
        data = await api.getHome(signal);
      } else {
        const params = musicListParams();
        params.set("limit", String(MUSIC_PAGE_LIMIT));
        if (append) params.set("offset", String(request.offset));
        music().mode = "library";
        data = await api.getTracks(params, signal);
      }
      // Validate the page before committing a selection, extending the queue
      // or retiring the original load-more button. Empty results are valid.
      for (let attempt = 0; ; attempt++) {
        const rows = data?.[catalogue?.field || "tracks"];
        if (!rebased && (!validMusicRows(rows, request.searching) || (!rows.length && data.hasMore)
            || (data.offset != null && data.offset !== request.offset))) {
          throw new Error("音乐列表数据不完整，请重试");
        }
        if (listsPromise) await listsPromise;
        if (!request.recheckSelection || !readPage || !isMusicLoadCurrent(request)) break;
        if (!isTrackAccountCurrent(request.account)) { finishMusicLoad(request); return; }
        // Reuse this selection's signal, route and loading state. A field patch
        // cannot bring back missing items or repair a server-side sort.
        if (attempt >= 2) throw new Error("音乐库列表正在变化，请重试");
        request.recheckSelection = false;
        request.confirmedTracks = null;
        data = await readPage();
      }
    } catch (error) {
      if (options.canReportFailure && !options.canReportFailure()) {
        // This maintenance read still finishes its own loading lifecycle, but
        // must not turn an obsolete failure into a new status or retry panel.
        if (requestStatusOwner === request) requestStatusOwner = null;
        finishMusicLoad(request);
        return;
      }
      const preservedFavoriteFailure = request.preservedFavoriteFailure && options.canReportFailure?.();
      const preservedRatingFailure = request.preservedRatingFailure && options.canReportFailure?.();
      const current = isMusicLoadCurrent(request);
      const foreground = current && isForegroundCurrent(request)
        && (requestStatusOwner === request || preservedFavoriteFailure || preservedRatingFailure);
      const recoverable = current && !append && !background
        && ["library", "artists", "albums", "playlist", "history", "smart"].includes(music().mode);
      if (recoverable) {
        // An existing retry stays usable while a song owns the status. A new
        // retry is needed only if the song selection also fails, in either order.
        const previous = !foreground && options.retryFailure;
        const failure = Object.assign(previous || { message: error?.message || "音乐列表读取失败", restoreLast: options.restoreLast === true },
          { navigation: request.navigation, generation: request.generation, selection: request.selection, account: request.account });
        if (foreground || previous || request.failedSelection === foregroundGeneration) musicListFailure = failure;
        else if (trackOpenRequest && isForegroundCurrent(trackOpenRequest)) trackOpenRequest.listFailure = failure;
      }
      if (!foreground) {
        finishMusicLoad(request);
        if (recoverable && request.failedSelection === foregroundGeneration && state.activeView === "music") view.refreshMusicLibraryContent();
        return;
      }
      music().loading = false;
      music().loadingMore = false;
      // A carried favorite hint kept its status while this read was pending.
      // Once it is cleared, the still-current read owns its failure again.
      if (preservedFavoriteFailure || preservedRatingFailure) setRequestStatus(request, music().status);
      settleRequestStatus(request, error?.message || "音乐列表读取失败");
      finishMusicLoad(request);
      // UI callers present the rejection through showError; rendering here
      // would rebuild the entire music view a second time in their catch.
      throw error;
    }
    if (!isMusicLoadCurrent(request)) {
      finishMusicLoad(request);
      return;
    }
    const incomingTracks = request.confirmedTracks && isTrackAccountCurrent(request.account)
      ? (data.tracks || []).map(track => mergeReadConfirmation(request, track))
      : data.tracks || [];
    const followsListQueue = music().queue === music().data?.tracks;
    const repairFocus = rebased ? { appendStart: music().data?.[artistMode ? "artists" : albumMode ? "albums" : "tracks"]?.length || 0 } : undefined;
    const extend = append && !rebased;
    const previousRawTracks = extend ? music().data?.rawTracks || music().data?.tracks || [] : [];
    const mergedRawTracks = extend ? [...previousRawTracks, ...incomingTracks] : incomingTracks;
    const { searching } = request;
    const previousSearchCount = searching && extend ? music().data?.tracks?.length || 0 : 0;
    if (!searching) searchDuplicateSession = null;
    const mergedTracks = searching
      ? collapseSearchPage(request, previousRawTracks, incomingTracks, mergedRawTracks)
      : mergedRawTracks;
    const previousArtists = extend && artistMode ? music().data?.artists || [] : [];
    const mergedArtists = artistMode ? (extend ? [...previousArtists, ...(data.artists || [])] : data.artists || []) : data.artists;
    const previousAlbums = extend && albumMode ? music().data?.albums || [] : [];
    const mergedAlbums = albumMode ? (extend ? [...previousAlbums, ...(data.albums || [])] : data.albums || []) : data.albums;
    displayedListSelection = request.selection;
    music().data = artistMode
      ? { ...data, artists: mergedArtists, tracks: [] }
      : albumMode
        ? { ...data, albums: mergedAlbums, tracks: [] }
        : { ...data, tracks: mergedTracks, rawTracks: mergedRawTracks, rawLoaded: mergedRawTracks.length };
    if (searchDuplicateSession) {
      searchDuplicateSession.data = music().data;
      searchDuplicateSession.raw = mergedRawTracks;
      searchDuplicateSession.rawLength = mergedRawTracks.length;
      searchDuplicateSession.tracks = mergedTracks;
    }
    music().summary = data.summary || music().summary;
    music().artists = mergedArtists || music().artists || [];
    music().albums = mergedAlbums || music().albums || [];
    music().genres = data.genres || music().genres || [];
    music().languages = data.languages || data.summary?.languages || music().languages || [];
    music().activePlaylist = data.playlist || null;
    music().activeSmartPlaylist = data.smartPlaylist || null;
    if (!background && !artistMode && !albumMode && !music().current && !trackOpenController
        && !hasIdleQueue(playbackAccount()) && (!append || followsListQueue) && isForegroundCurrent(request)) {
      queuePlaylistId = data.playlist?.id || "";
      music().queue = mergedTracks;
    }
    music().loading = false;
    music().loadingMore = false;
    music().hasMore = Boolean(data.hasMore);
    settleRequestStatus(request, artistMode
      ? (data.total ? "" : "没有匹配的歌手")
      : albumMode
        ? (data.total ? "" : "没有匹配的专辑")
        : emptyMusicMessage(data.total || music().queue.length));
    const idleLibrary = music().mode === "library" && !searching && !music().current && music().queue === mergedTracks;
    const appendedInPlace = !background && extend && (
      artistMode
        ? view.appendArtistPage(data.artists || [], previousArtists.length)
        : albumMode
          ? view.appendAlbumPage(data.albums || [], previousAlbums.length)
          : idleLibrary
            ? view.appendIdleLibraryTrackPage?.(mergedTracks, previousRawTracks.length)
            : Boolean(music().current) && (searching
              ? view.appendSearchTrackPage?.(mergedTracks, previousSearchCount)
              : !music().query && view.appendLibraryTrackPage(incomingTracks, previousRawTracks.length))
    );
    const restoreAllowed = !background && (options.restoreLast === true || (!options.keepCurrent && options.restoreLast !== false));
    const restoreAccount = restoreAllowed ? playbackAccount()?.owner : "";
    if (restoreAllowed && !restoreAccount && isForegroundCurrent(request)) await restoreLastTrack(request);
    if (!ownsMusicLoad(request) || request.selection !== listSelectionKey()) {
      finishMusicLoad(request);
      return;
    }
    lastAcceptedListRead = { generation: request.generation, navigation: request.navigation,
      selection: request.selection, account: request.account };
    finishMusicLoad(request, deferSideLists);
    if (deferSideLists) void readSideLists();
    if (background) return;
    if (!isForegroundCurrent(request)) {
      // Picking a song changes playback ownership, but this request still owns
      // the selected list. Update only a mounted library panel, never its route
      // or player page. Appends retain their previous scroll position.
      const refreshedInPlace = !appendedInPlace && view.refreshMusicLibraryContent(repairFocus);
      if (append && refreshedInPlace) view.restoreMusicPanelScroll(appendScrollTop);
      return;
    }
    view.renderStats();
    if (!appendedInPlace && !view.refreshMusicLibraryContent(repairFocus)) view.refresh();
    if (append && !appendedInPlace) view.restoreMusicPanelScroll(appendScrollTop);
    if (!options.skipRoute) {
      const writer = options.replaceRoute ? router.replace : router.push;
      writer(router.overrides());
    }
    if (restoreAccount && isForegroundCurrent(request)) void restoreLastTrack();
  }

  function finishMusicLoad(request, keepSideLists = false) {
    if (!ownsMusicLoad(request)) return;
    // Only a successful catalog read can hand pending sidebar reads over to
    // navigation and per-list ownership after the main request finishes.
    request.keepSideLists = keepSideLists;
    musicLoadController = null;
    musicLoadRequest = null;
    request.controller.abort();
    music().loading = false;
    music().loadingMore = false;
    settleRequestStatus(request, "");
    if (!request.background) view.setMusicListLoadingState(false);
  }

  function loadPlaylists(signal, owner, options) {
    return loadSideList("playlists", "playlistsLoadedAt", "getPlaylists", signal, owner, options);
  }

  function loadSmartPlaylists(signal, owner) {
    return loadSideList("smartPlaylists", "smartPlaylistsLoadedAt", "getSmartPlaylists", signal, owner);
  }

  function isSideListOwnerCurrent(owner) {
    if (!owner || ownsMusicLoad(owner)) return true;
    if (!owner.keepSideLists) return false;
    try {
      const account = captureWebAccount();
      return account.revision === owner.account.revision && (!owner.account.owner || account.owner === owner.account.owner);
    } catch { return false; }
  }

  async function loadSideList(kind, loadedAt, method, signal, owner, { account, rejectErrors = false, receiptSummaries } = {}) {
    ensureMusicState(state);
    sideListRequests[kind]?.controller.abort();
    const controller = new AbortController();
    const request = { controller, generation: ++sideListGenerations[kind], navigation: navigationGeneration };
    sideListRequests[kind] = request;
    const abort = () => { if (!owner?.keepSideLists) controller.abort(); };
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    const isCurrent = () => !controller.signal.aborted && request.navigation === navigationGeneration
      && request.generation === sideListGenerations[kind] && sideListRequests[kind] === request
      && (!receiptSummaries || state.activeView === "music")
      && isSideListOwnerCurrent(owner) && (!account || isPlaylistAccountCurrent(account));
    try {
      const data = await api[method](controller.signal);
      if (!isCurrent()) return false;
      const list = data?.[kind];
      if (!validMusicRows(list)) throw new Error("歌单数据不完整，请重试");
      music()[kind] = receiptSummaries ? mergeRecoveredPlaylists(list, receiptSummaries) : list;
      music()[loadedAt] = Date.now();
      if (owner?.keepSideLists || receiptSummaries) view.refreshSidebarPlaylists(kind);
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      if (rejectErrors) throw error;
      music()[kind] = music()[kind] || [];
      return true;
    } finally {
      signal?.removeEventListener("abort", abort);
      if (sideListRequests[kind] === request) sideListRequests[kind] = null;
    }
  }

  function sideListCacheFresh(loadedAt) {
    return Number(loadedAt || 0) > 0 && Date.now() - Number(loadedAt) < 60000;
  }

  // ---------- 打开单曲 ----------
  async function openTrack(trackId, options = {}) {
    ensureMusicState(state);
    if (!trackId) return null;
    const restoreOwner = options.restoreOwner;
    const restoring = Boolean(restoreOwner || options.restoreGuard);
    const restoreIsCurrent = () => (!restoreOwner || (isMusicLoadCurrent(restoreOwner) && isForegroundCurrent(restoreOwner)))
      && (!options.restoreGuard || options.restoreGuard());
    if (restoring && !restoreIsCurrent()) return null;
    if (!restoring) {
      foregroundGeneration += 1;
      const pendingSearch = view.cancelNavigationTimers?.();
      // Selecting a song in the current list must not abandon the query
      // already shown in its input. Routes and suggestions cancel it first.
      if (pendingSearch && state.activeView === "music" && !music().trackPageOpen && !options.openPage && !musicLoadRequest) {
        void loadMusic({ replaceRoute: true, keepCurrent: true }).catch(showError);
      }
      clearQueueOrderFailure();
      view.syncFavoriteFeedback?.();
    }
    cancelTrackRequest();
    const request = { kind: "track", navigation: navigationGeneration, foreground: foregroundGeneration };
    const previousTrackId = music().current?.id || "";
    if (music().current?.id === trackId && player.getAudio().src && !options.forceReload) {
      if (options.queueSelection) {
        acceptTrackQueueSelection(options.queueSelection, music().current);
        rememberLastTrack(music().current);
        view.refreshQueueSurface();
      }
      if (options.openPage) {
        music().trackPageOpen = true;
        music().playerStageOpen = false;
        view.refresh();
        if (!options.skipRoute) router.push({ ...router.overrides(), musicTrackId: trackId });
      }
      if (options.autoplay !== false) player.play();
      return music().current;
    }
    if (music().current?.id && music().current.id !== trackId) {
      saveProgressSoon(null, { immediate: true });
    }
    const generation = ++trackOpenGeneration;
    trackOpenController?.abort();
    const controller = new AbortController();
    trackOpenController = controller;
    trackOpenAutoplay = options.autoplay !== false;
    trackOpenRestoreOwner = restoring ? restoreOwner || request : null;
    request.trackId = trackId;
    request.queueSelection = options.queueSelection;
    trackOpenRequest = request;
    const isCurrent = () => {
      if (controller.signal.aborted || generation !== trackOpenGeneration) return false;
      return isForegroundCurrent(request) && restoreIsCurrent();
    };
    const discardStaleRequest = () => {
      if (trackOpenController !== controller || generation !== trackOpenGeneration) return;
      if (trackOpenRestoreOwner) restoreAttemptKey = "";
      releaseTrackOpen();
      music().openingTrackId = "";
      settleRequestStatus(request, "");
      view.setTrackOpeningState("");
    };
    music().openingTrackId = trackId;
    setRequestStatus(request, "正在打开歌曲");
    view.setTrackOpeningState(trackId);
    const background = progressHidden;
    let data;
    let trackAccount;
    try {
      request.account = captureWebAccount();
      const resumeRead = resumePositions.atRead(trackId, request.account);
      data = await api.getTrack(trackId, musicListParams(), controller.signal);
      if (isCurrent()) {
        if (!validTrackDetail(data?.track, trackId)) throw new Error("歌曲资料不完整或与所选歌曲不符，请重试");
        trackAccount = captureWebAccount();
        if (request.confirmedTracks && trackAccount.owner === request.account.owner && trackAccount.revision === request.account.revision) {
          data = { ...data, track: mergeReadConfirmation(request, data.track) };
        }
        const resumeMs = resumePositions.positionFor(resumeRead, data.track.id, trackAccount);
        if (resumeMs !== null) data = { ...data, track: { ...data.track, positionMs: resumeMs } };
      }
    } catch (error) {
      if (!isCurrent()) {
        discardStaleRequest();
        return null;
      }
      music().openingTrackId = "";
      settleRequestStatus(request, error?.message || "歌曲打开失败");
      if (!restoring) {
        if (musicLoadRequest) musicLoadRequest.failedSelection = request.foreground;
        if (request.listFailure?.generation === musicLoadGeneration) musicListFailure = request.listFailure;
      }
      releaseTrackOpen();
      view.setTrackOpeningState("");
      if (!restoring && [404, 410].includes(error?.status) && playbackAccount()?.owner) removeTrackFromQueue(trackId);
      if (state.activeView === "music") view.refresh();
      throw error;
    }
    if (!isCurrent()) {
      discardStaleRequest();
      return null;
    }
    music().current = data.track;
    music().lyrics = data.lyrics || { raw: "", lines: [] };
    music().prevId = data.prevId || "";
    music().nextId = data.nextId || "";
    music().openingTrackId = "";
    settleRequestStatus(request, "");
    playReportSession += 1;
    cancelProgressClock();
    // Advancing the queue in the background is not a new user claim. A fresh
    // detail GET must not outrank another tab or extend the original lifetime.
    const hidden = background || progressHidden;
    const source = hidden?.account && hidden.account.owner === trackAccount.owner && hidden.account.revision === trackAccount.revision
      ? hidden.source : null;
    progressSession = source?.trackId === data.track.id
      ? source
      : createMusicProgressSession(data.track.id, "", source?.startedAt ?? data.serverClockMs);
    progressClaimRequired = Boolean(source || progressHidden);
    playedReport = null;
    music().playReportedTrackId = "";
    music().lyricFollowPaused = false;
    music().libraryDrawerOpen = false;
    const shouldOpenPage = Boolean(options.openPage || music().trackPageOpen);
    music().trackPageOpen = shouldOpenPage;
    music().playerStageOpen = false;
    currentLyricIndexReset();
    if (options.queueSelection) acceptTrackQueueSelection(options.queueSelection, data.track);
    let resumedSavedQueue = false;
    if (!previousTrackId) {
      const account = playbackAccount();
      if (account && !hasIdleQueue(account)) {
        const saved = options.savedPlaybackQueue || (options.restoreRouteQueue && readMusicQueuePreference(account.owner));
        if (saved?.currentId === data.track.id) {
          applySavedPlaybackQueue(saved, account);
          resumedSavedQueue = true;
        }
      }
    }
    if (!music().queue.length || !music().queue.some((track) => track.id === data.track.id)) {
      queuePlaylistId = "";
      music().queue = options.prependSavedTrack ? [data.track, ...music().queue] : [data.track];
    }
    if (!resumedSavedQueue) rememberLastTrack(data.track);
    player.load(data.track, trackOpenAutoplay, { reclaim: !source });
    releaseTrackOpen();
    view.setTrackOpeningState("");
    if (state.activeView === "music") {
      if (shouldOpenPage || !view.refreshCurrentTrackSurfaces(previousTrackId)) view.refresh();
    }
    if (!options.skipRoute && shouldOpenPage) {
      router.push({ ...router.overrides(), musicTrackId: data.track.id });
    }
    return data.track;
  }

  let currentLyricIndexValue = -1;
  function currentLyricIndexReset() {
    currentLyricIndexValue = -1;
  }

  function openTrackFromList(track, tracks = [], options = {}) {
    const item = normalizeQueueTrack(track);
    if (!item) return Promise.resolve(null);
    const source = uniqueQueueTracks(tracks);
    const queueSelection = {
      tracks: source.some((candidate) => candidate.id === item.id) ? source : [item],
      playlistId: tracks === music().data?.tracks ? music().activePlaylist?.id || "" : "",
      editRevision: queueEditRevision
    };
    return openTrack(item.id, { ...options, queueSelection });
  }

  function acceptTrackQueueSelection(selection, track) {
    if (selection.editRevision !== queueEditRevision) {
      // Explicit edits to the active queue take precedence over the pending list selection.
      if (!music().queue.some(item => item.id === track.id)) {
        noteQueueAddition(selection.playlistId);
        music().queue = [track, ...music().queue];
      }
      return;
    }
    idleQueueAccount = null;
    queuePlaylistId = selection.playlistId;
    music().queue = selection.tracks;
    music().queueVisibleLimit = 120;
  }

  function uniqueQueueTracks(tracks = []) {
    const seen = new Set();
    const result = [];
    for (const track of tracks || []) {
      const item = normalizeQueueTrack(track);
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      result.push(item);
    }
    return result;
  }

  function normalizeQueueTrack(track) {
    if (!track?.id) return null;
    return {
      ...track,
      title: track.title || track.fileName || "未知歌曲",
      artist: track.artist || "未知歌手",
      album: track.album || "未知专辑"
    };
  }

  function withoutQueueTrack(queue, trackId) {
    return (queue || []).filter((track) => track.id !== trackId);
  }

  // ---------- 队列操作 ----------
  function noteQueueAddition(playlistId = music().activePlaylist?.id) {
    // A track from another list turns the queue into a local mix. Returning
    // to its old playlist must not write that mix back as a partial order.
    if (queuePlaylistId && queuePlaylistId !== playlistId) queuePlaylistId = "";
  }

  function queueForInsertion(trackId) {
    const current = music().queue || [];
    const queue = withoutQueueTrack(current, trackId);
    if (queue.length === current.length) noteQueueAddition();
    return queue;
  }

  function queueTrackNext(track) {
    const item = normalizeQueueTrack(track);
    if (!item) return;
    const currentId = music().current?.id || "";
    const queue = queueForInsertion(item.id);
    const currentIndex = currentId ? queue.findIndex((entry) => entry.id === currentId) : -1;
    queue.splice(currentIndex >= 0 ? currentIndex + 1 : 0, 0, item);
    music().queue = queue;
    savePlaybackQueueEdit();
    music().status = `下一首播放「${item.title || "歌曲"}」`;
    view.refreshQueueSurface();
  }

  function appendTrackToQueue(track) {
    const item = normalizeQueueTrack(track);
    if (!item) return;
    const queue = queueForInsertion(item.id);
    queue.push(item);
    music().queue = queue;
    savePlaybackQueueEdit();
    music().status = `已加入队列「${item.title || "歌曲"}」`;
    view.refreshQueueSurface();
  }

  function canSelectListTracks() {
    const accepted = lastAcceptedListRead;
    if (!accepted || state.activeView !== "music" || music().trackPageOpen || music().loading
        || accepted.navigation !== navigationGeneration || accepted.selection !== listSelectionKey() || getListReadFailure()) return false;
    try {
      const account = captureWebAccount();
      return account.revision === accepted.account.revision && (!accepted.account.owner || account.owner === accepted.account.owner);
    } catch { return false; }
  }

  function appendSelectedTracksToQueue(trackIds) {
    if (!canSelectListTracks()) return null;
    const wanted = new Set(trackIds);
    const queue = music().queue || [];
    const existing = new Set(queue.map(track => track.id));
    if (music().current?.id) existing.add(music().current.id);
    const additions = [];
    let alreadyQueued = 0;
    for (const track of music().data?.tracks || []) {
      if (!wanted.delete(track.id)) continue;
      if (existing.has(track.id)) alreadyQueued++;
      else additions.push(normalizeQueueTrack(track));
    }
    // A confirmed batch owns the idle queue even while the user browses for
    // more songs before starting playback.
    if (additions.length) {
      noteQueueAddition();
      music().queue = [...queue, ...additions];
      view.refreshQueueSurface();
    }
    if (additions.length || alreadyQueued) savePlaybackQueueEdit();
    return { added: additions.length, alreadyQueued };
  }

  function moveQueueTrack(trackId, offset) {
    if (!Number.isInteger(offset) || !offset) return;
    const previousQueue = [...(music().queue || [])];
    const queue = [...previousQueue];
    const index = queue.findIndex((track) => track.id === trackId);
    const nextIndex = index + offset;
    if (index < 0 || nextIndex < 0 || nextIndex >= queue.length) return;
    const [item] = queue.splice(index, 1);
    queue.splice(nextIndex, 0, item);
    music().queue = queue;
    savePlaybackQueueEdit();
    music().status = `已调整「${item.title || "歌曲"}」顺序`;
    view.refreshQueueSurface({ queueMove: { trackId, fromIndex: index, toIndex: nextIndex } });
    const request = queueOrderOwner(queue);
    request.rollbackQueue = previousQueue;
    persistPlaylistQueueOrder(queue, request).catch((error) => {
      if (!isQueueOrderCurrent(request)) return;
      music().queue = music().queue === request.queue ? request.rollbackQueue
        : restoreConfirmedQueueOrder(request.rollbackQueue, music().queue);
      savePlaybackQueueEdit();
      applyConfirmedPlaylistOrder(request.confirmedPlaylist);
      view.refreshQueueSurface();
      const { navigation, foreground, playlistId, webAccountOwner, webAccountRevision } = request;
      queueOrderFailure = { navigation, foreground, playlistId, webAccountOwner, webAccountRevision,
        error, message: error?.message || "请稍后重试" };
      showError(error);
    });
  }

  function getQueueOrderFailure() {
    const failure = queueOrderFailure;
    return failure && isForegroundCurrent(failure) && isQueueOrderAccountCurrent(failure)
      && state.activeView === "music" && !music().trackPageOpen && music().mode === "playlist"
      && music().activePlaylistId === failure.playlistId ? failure : null;
  }

  function clearQueueOrderFailure() {
    if (!queueOrderFailure) return;
    if (state.music?.status === queueOrderFailure.message) music().status = "";
    queueOrderFailure = null;
  }

  function dismissQueueOrderFailure() {
    if (!queueOrderFailure) return;
    clearQueueOrderFailure();
    view.syncFavoriteFeedback?.();
  }

  function removeTrackFromQueue(trackId) {
    if (!trackId || music().current?.id === trackId) return;
    const queue = music().queue || [];
    const removed = queue.find((track) => track.id === trackId);
    if (!removed) return;
    if (music().openingTrackId === trackId) cancelTrackRequest();
    music().queue = queue.filter((track) => track.id !== trackId);
    savePlaybackQueueEdit();
    music().status = `已移出队列「${removed.title || "歌曲"}」`;
    view.refreshQueueSurface();
  }

  function clearQueueAfterCurrent() {
    const current = music().current;
    const removable = queueRemovableCount();
    if (removable <= 0) return;
    const ok = window.confirm(current
      ? `清空队列中的其他 ${formatNumberSafe(removable)} 首歌曲？`
      : `清空播放队列中的 ${formatNumberSafe(removable)} 首歌曲？`);
    if (!ok) return;
    const openingTrackId = music().openingTrackId;
    if (openingTrackId && openingTrackId !== current?.id
        && (trackOpenRequest?.queueSelection || music().queue.some((track) => track.id === openingTrackId))) {
      cancelTrackRequest();
    }
    if (!current) {
      music().queue = [];
    } else {
      music().queue = (music().queue || []).filter((track) => track.id === current.id);
    }
    savePlaybackQueueEdit();
    music().queueVisibleLimit = 120;
    music().status = current ? "已清空其他队列歌曲" : "已清空播放队列";
    view.refreshQueueSurface();
  }

  function queueRemovableCount() {
    const queue = music().queue || [];
    if (!music().current) return queue.length;
    return queue.filter((track) => track.id !== music().current.id).length;
  }

  function queueTrackIds() {
    return uniqueTrackIds(music().queue || []);
  }

  function queueOrderOwner(queue) {
    const account = captureWebAccount();
    return { queue, editRevision: queueEditRevision, navigation: navigationGeneration, foreground: foregroundGeneration,
      list: music().data, activePlaylist: music().activePlaylist,
      mode: music().mode, playlistId: music().activePlaylistId,
      webAccountOwner: account.owner, webAccountRevision: account.revision };
  }

  function isQueueOrderCurrent(request) {
    if (!isQueueOrderAccountCurrent(request) || !isForegroundCurrent(request) || state.activeView !== "music"
        || music().mode !== request.mode || music().activePlaylistId !== request.playlistId
        || queueEditRevision !== request.editRevision) return false;
    // Rating and favorite receipts replace the row objects without editing the queue.
    const queue = music().queue;
    return queue === request.queue || (queue.length === request.queue.length
      && queue.every((track, index) => track.id === request.queue[index].id));
  }

  function isQueueOrderAccountCurrent(request) {
    try {
      const account = captureWebAccount();
      return account.revision === request.webAccountRevision && (!request.webAccountOwner || account.owner === request.webAccountOwner);
    } catch { return false; }
  }

  function restoreConfirmedQueueOrder(confirmedQueue, members) {
    const current = new Map(members.map(track => [track.id, track]));
    const known = new Set(confirmedQueue.map(track => track.id));
    const ordered = confirmedQueue.filter(track => current.has(track.id)).map(track => current.get(track.id));
    let index = 0;
    // Only undo ordering. Later membership edits and their new-track slots
    // belong to the user, even when an earlier full-order write has settled.
    return members.map(track => known.has(track.id) ? ordered[index++] : track);
  }

  function completePlaylist(list) {
    return Array.isArray(list.tracks) && !list.hasMore && (list.total == null || list.total === list.tracks.length);
  }

  function confirmedPlaylistIds(data) {
    // Older servers ignore return=receipt and still return the full detail.
    if (completePlaylist(data)) return data.tracks.map(track => track?.id);
    const ids = data.trackIds;
    if (!Array.isArray(ids) || data.hasMore || data.total !== ids.length || data.playlist.trackCount !== ids.length) return null;
    return ids;
  }

  function orderedPlaylistRows(rows, ids) {
    if (!Array.isArray(rows) || rows.length !== ids.length) return null;
    if (rows.every((track, index) => track.id === ids[index])) return rows;
    const byId = new Map();
    for (const row of rows) byId.set(row.id, row);
    const ordered = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) return null;
      ordered.push(row);
      byId.delete(id);
    }
    return ordered;
  }

  function applyConfirmedPlaylistOrder(receipt) {
    if (!receipt || receipt.list !== music().data || receipt.activePlaylist !== music().activePlaylist) return;
    const { list, playlist, ids } = receipt;
    let changed = false;
    if (list?.playlist?.id === playlist.id) {
      // The saved playlist can differ from the playback queue. Only reorder
      // complete, matching rows and retain any newer local song metadata.
      if (ids) {
        if (!completePlaylist(list)) return;
        const tracks = orderedPlaylistRows(list.tracks, ids);
        const raw = list.rawTracks === list.tracks ? tracks : list.rawTracks && orderedPlaylistRows(list.rawTracks, ids);
        if (!tracks || (list.rawTracks && !raw)) return;
        changed = tracks !== list.tracks;
        list.tracks = tracks;
        if (raw) list.rawTracks = raw;
      }
      list.playlist = playlist;
    }
    music().activePlaylist = playlist;
    if (changed) view.refreshMusicLibraryContent({ playlistOrder: true });
  }

  function writePlaylistQueueOrder(playlistId, queue, trackIds, owner) {
    const key = JSON.stringify([owner.webAccountOwner, owner.webAccountRevision, playlistId]);
    let writes = playlistOrderWrites.get(key);
    if (!writes) {
      if (playlistOrderWrites.size >= playlistOrderCapacity) return Promise.reject(new Error("歌单排序保存繁忙，请稍后重试"));
      writes = { active: null, pending: null, confirmedQueue: owner.rollbackQueue || queue };
      playlistOrderWrites.set(key, writes);
    }
    return new Promise((resolve, reject) => {
      const job = { queue, trackIds, owner, resolve, reject };
      if (writes.active) {
        // A full order replaces earlier unsent adjustments for this playlist.
        // Keep one physical write and only the user's latest pending order.
        writes.pending?.resolve(null);
        writes.pending = job;
      } else {
        void send(job);
      }
    });

    async function send(job) {
      writes.active = job;
      try {
        if (!isQueueOrderAccountCurrent(job.owner)) throw Object.assign(new Error("账号已切换，请重新操作"), { code: "ACCOUNT_CHANGED" });
        const data = await api.reorderPlaylist(playlistId, { trackIds: job.trackIds });
        writes.confirmedQueue = job.queue;
        // If a subsequent move fails, the list needs the last confirmed
        // order too. Retain only the summary and IDs from the response.
        writes.confirmedPlaylist = data?.playlist?.id === playlistId ? {
          playlist: data.playlist, list: job.owner.list, activePlaylist: job.owner.activePlaylist,
          ids: confirmedPlaylistIds(data)
        } : null;
        job.owner.confirmedPlaylist = writes.confirmedPlaylist;
        job.resolve(data);
      } catch (error) {
        job.owner.rollbackQueue = restoreConfirmedQueueOrder(writes.confirmedQueue, job.owner.rollbackQueue || job.queue);
        job.owner.confirmedPlaylist = writes.confirmedPlaylist;
        job.reject(error);
      } finally {
        const next = writes.pending;
        writes.pending = null;
        if (next) void send(next);
        else playlistOrderWrites.delete(key);
      }
    }
  }

  async function persistPlaylistQueueOrder(queue = music().queue || [], request = queueOrderOwner(queue)) {
    const playlistId = music().mode === "playlist" ? String(music().activePlaylistId || "").trim() : "";
    if (!playlistId || (queuePlaylistId !== null && queuePlaylistId !== playlistId)) return null;
    const trackIds = uniqueTrackIds(queue);
    if (!trackIds.length) return null;
    const data = await writePlaylistQueueOrder(playlistId, queue, trackIds, request);
    if (!data) return null;
    if (!isQueueOrderAccountCurrent(request)) return data;
    invalidatePlaylistCache();
    if (!isQueueOrderCurrent(request) || request.list !== music().data || request.activePlaylist !== music().activePlaylist) return data;
    music().status = "歌单顺序已保存";
    applyConfirmedPlaylistOrder(request.confirmedPlaylist);
    return data;
  }

  function uniqueTrackIds(queue = []) {
    const seen = new Set();
    const result = [];
    for (const track of queue || []) {
      const id = String(track?.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
    return result;
  }

  // ---------- 播放控制 ----------
  async function playAdjacent(direction, options = {}) {
    ensureMusicState(state);
    const queue = music().queue || [];
    if (!queue.length) return;
    if (music().shuffle && queue.length > 1) {
      const candidates = queue.filter((track) => track.id !== music().current?.id);
      const target = candidates[Math.floor(Math.random() * candidates.length)];
      if (target) await openTrack(target.id, { autoplay: options.autoplay !== false });
      return;
    }
    const currentIndex = queue.findIndex((track) => track.id === music().current?.id);
    let nextIndex = currentIndex + direction;
    if (nextIndex < 0 || nextIndex >= queue.length) {
      const wrap = options.wrap ?? (music().repeat === "all");
      if (!wrap) return;
      nextIndex = nextIndex < 0 ? queue.length - 1 : 0;
    }
    const target = queue[nextIndex] || queue[0];
    if (target) await openTrack(target.id, { autoplay: options.autoplay !== false });
  }

  function togglePlayback() {
    setPlayback(!music()?.current || player.getAudio().paused);
  }

  function setPlayback(playing) {
    ensureMusicState(state);
    // Only an explicit command changes the pending selection. The outgoing
    // track can pause naturally at its end while the next detail is loading.
    if (trackOpenController) {
      trackOpenAutoplay = playing;
      if (playing) return;
    }
    if (!music().current) {
      const first = music().queue[0];
      if (playing && first) openTrack(first.id, { autoplay: true }).catch(showError);
      return;
    }
    if (playing) player.play();
    else if (!player.getAudio().paused) player.pause();
  }

  function setPlaybackSpeed(value) {
    const speed = normalizePlaybackSpeed(value);
    music().playbackSpeed = speed;
    player.setRate(speed);
    writePlaybackSpeedPreference(speed);
    view.updatePlaybackUi();
  }

  function setSleepTimer(minutes) {
    player.setSleepTimer(minutes);
  }

  function toggleShuffleMode() {
    music().shuffle = !music().shuffle;
    writeShufflePreference(music().shuffle);
    view.updatePlaybackModeControls();
  }

  function cycleRepeatMode() {
    music().repeat = nextRepeat(music().repeat);
    writeRepeatPreference(music().repeat);
    view.updatePlaybackModeControls();
  }

  // ---------- 收藏 / 评分 ----------
  function affectsPendingSelection(confirmed) {
    // Both writes touch updated_at, and a first write creates a state row
    // whose empty last_played_at precedes NULL in the recent-play sort.
    if (music().mode === "library") return ("favorite" in confirmed && music().favorite)
      || ["favorite", "rating", "played"].includes(music().sort);
    if (music().mode !== "smart") return false;
    const id = music().activeSmartPlaylistId;
    return ["favorites", "toprated", "rediscover"].includes(id) || (id === "unrated" && "rating" in confirmed);
  }

  // Reads can hold a pre-commit response even after the user leaves the view
  // that initiated the write. Only patch those reads, never a future refresh.
  function recordTrackConfirmation(confirmed, owner, revision, intent) {
    for (const read of [musicLoadRequest, trackOpenRequest]) {
      if (!read?.account || read.account.owner !== owner || read.account.revision !== revision
          || (read.trackId && read.trackId !== confirmed.id)) continue;
      const byTrack = read.confirmedTracks ||= new Map();
      byTrack.set(confirmed.id, { ...byTrack.get(confirmed.id), ...confirmed });
      // The original view already maintains its own list after a save. A
      // different, still pending filter must settle its own first page instead.
      if (read === musicLoadRequest && !read.append && !read.background && state.activeView === "music"
          && (read.navigation !== intent.navigation || read.selection !== intent.selection)
          && isMusicLoadCurrent(read) && affectsPendingSelection(confirmed)) read.recheckSelection = true;
    }
  }

  function mergeReadConfirmation(read, track) {
    const confirmed = read.confirmedTracks.get(track?.id);
    return confirmed ? { ...track, ...confirmed } : track;
  }

  function applyTrackUpdate(updated) {
    searchDuplicateSession = null;
    const patchTrack = track => track?.id === updated.id ? { ...track, ...updated } : track;
    music().current = patchTrack(music().current);
    music().queue = (music().queue || []).map(patchTrack);
    const selection = trackOpenRequest?.queueSelection;
    if (selection) selection.tracks = selection.tracks.map(patchTrack);
    const data = music().data;
    if (Array.isArray(data?.rawTracks)) data.rawTracks = data.rawTracks.map(patchTrack);
    if (!data?.tracks) return;
    const previous = data.tracks;
    const searching = music().mode === "library" && music().query && Array.isArray(data.rawTracks);
    const textChanged = "title" in updated || "artist" in updated || "album" in updated || "fileName" in updated;
    const groupIndex = searching ? previous.findIndex(track => track?.duplicateIds?.includes(updated.id)) : -1;
    let regroup = searching && ("title" in updated || "artist" in updated)
      && data.rawTracks.some(track => track?.id === updated.id);
    if (groupIndex >= 0 && !regroup) {
      // Rank the actual files, never the aggregate row with its borrowed score.
      // Preserve unrelated rows and the currently playing version in the queue.
      const ids = previous[groupIndex].duplicateIds;
      const members = new Set(ids);
      const raw = data.rawTracks.filter(track => members.has(track?.id));
      const group = collapseDuplicateTracks(raw);
      if (group.length === 1 && raw.length === ids.length) {
        data.tracks = previous.slice();
        data.tracks[groupIndex] = group[0];
      } else regroup = true;
    } else if (!regroup) data.tracks = previous.map(patchTrack);
    if (regroup) data.tracks = collapseDuplicateTracks(data.rawTracks);
    if (state.activeView !== "music" || music().mode !== "library") return;
    if (regroup) view.refreshMusicLibraryContent({ preserveTrackFocus: true });
    else if (groupIndex >= 0 || textChanged) {
      const index = groupIndex >= 0 ? groupIndex : previous.findIndex(track => track?.id === updated.id);
      if (index >= 0) view.refreshTrackResult(previous[index], data.tracks[index], index);
    }
  }

  function trackMetadataRequiresReload(kind) {
    if (music().mode === "smart") return true;
    if (kind === "favorite" && (music().favorite || music().sort === "favorite")) return true;
    if (kind === "rating" && music().sort === "rating") return true;
    return false;
  }

  function writeFavorite(id, favorite, account) {
    const key = JSON.stringify([account.owner, account.revision, id]);
    return new Promise((resolve, reject) => {
      const job = { favorite, resolve, reject };
      const active = favoriteWrites.get(key);
      if (active) {
        // Only the last unsent choice matters. Keep the target from the click,
        // even if a detail read changes the visible state before dispatch.
        active.next?.resolve(null);
        active.next = job;
        return;
      }
      const slot = { next: null };
      favoriteWrites.set(key, slot);
      void send(job, slot);
    });

    async function send(job, slot) {
      while (job) {
        try {
          if (!isTrackAccountCurrent(account)) job.resolve(null);
          else {
            const { track } = await api.setFavorite(id, job.favorite) || {};
            if (track?.id !== id || typeof track.favorite !== "boolean") throw new Error("无法确认歌曲收藏结果，请刷新后重试");
            job.resolve(track);
          }
        } catch (error) { job.reject(error); }
        job = slot.next;
        slot.next = null;
      }
      // List maintenance and UI feedback must never hold up the next POST.
      favoriteWrites.delete(key);
    }
  }

  async function toggleFavorite(trackId) {
    const id = String(trackId || "").trim();
    if (!id) return;
    let account;
    try { account = captureWebAccount(); } catch { return; }
    const owner = { account, navigation: navigationGeneration, foreground: foregroundGeneration,
      selection: listSelectionKey(), generation: musicLoadGeneration, pendingRead: Boolean(musicLoadRequest),
      feedbackId: ++favoriteFeedbackSequence };
    const source = favoriteTrackSource(id);
    let receipt;
    try {
      receipt = await writeFavorite(id, !Boolean(source?.favorite), account);
      if (!receipt || !isTrackAccountCurrent(account)) return;
    } catch (error) {
      if (canReportFavoriteFailure(owner) && owner.generation === musicLoadGeneration) {
        publishFavoriteFailure(owner, error, owner.generation, false);
        throw error;
      }
      return;
    }
    const confirmed = { id, favorite: receipt.favorite };
    recordTrackConfirmation(confirmed, account.owner, account.revision, owner);
    // A current receipt may refresh catalogue text used by the queue search.
    // A new view, a pending read or a newer score owns its own metadata.
    const updated = { ...confirmed };
    let textChanged = false;
    if (source && isFavoriteContextCurrent(owner) && owner.generation === musicLoadGeneration
        && !owner.pendingRead && favoriteTrackSource(id) === source) {
      for (const field of ["title", "artist", "album", "artistId", "albumId", "fileName"]) {
        if (typeof receipt[field] === "string" && receipt[field] !== source[field]) {
          updated[field] = receipt[field];
          textChanged = true;
        }
      }
    }
    applyTrackUpdate(updated);
    const surfaced = music().current || music().queue[0];
    if (state.activeView === "music" && surfaced?.id === id) view.refreshTrackMetadata(surfaced, { favoriteOnly: !textChanged });
    if (!isFavoriteContextCurrent(owner)) return;
    clearFavoriteFailure(owner);

    const reading = musicLoadRequest;
    if (reading) {
      if (reading.navigation !== owner.navigation || reading.selection !== owner.selection
          || reading.generation !== musicLoadGeneration || reading.account.owner !== account.owner
          || reading.account.revision !== account.revision) return;
      try { await reading.promise; } catch { return; }
      if (!isFavoriteContextCurrent(owner) || reading.generation !== musicLoadGeneration) return;
    }
    if (!isFavoriteContextCurrent(owner)) return;
    if (owner.pendingRead || owner.generation !== musicLoadGeneration) {
      const accepted = lastAcceptedListRead;
      // A failed append has no first-page recovery object. Its generation must
      // not be mistaken for a successful read or have its error replaced.
      if (!accepted || accepted.generation !== musicLoadGeneration || accepted.navigation !== owner.navigation
          || accepted.selection !== owner.selection || accepted.account.owner !== account.owner
          || accepted.account.revision !== account.revision) return;
    }
    if (!trackMetadataRequiresReload("favorite")) return;
    let refreshed;
    try {
      const feedback = getFavoriteFailure();
      const pending = loadMusic({ replaceRoute: true, keepCurrent: true, canReportFailure: () => canReportFavoriteFailure(owner),
        preserveFavoriteFailure: feedback && feedback.feedbackId > owner.feedbackId ? feedback : null,
        preserveRatingFailure: getRatingFailure() });
      refreshed = musicLoadRequest;
      await pending;
    } catch (error) {
      // Successful reads clear/abort their request too; compare the actual
      // maintenance generation rather than its live request/controller.
      if (canReportFavoriteFailure(owner) && refreshed?.generation === musicLoadGeneration
          && refreshed.selection === listSelectionKey() && isForegroundCurrent(refreshed)) {
        publishFavoriteFailure(owner, error, refreshed.generation, true);
        throw error;
      }
    }
  }

  function favoriteTrackSource(id) {
    return music().current?.id === id ? music().current
      : (music().queue || []).find(track => track.id === id) || (music().data?.tracks || []).find(track => track.id === id);
  }

  function canReportFavoriteFailure(owner) {
    // Once a newer failure has been cleared, a still-required maintenance read
    // may report its own failure instead of leaving a confirmed write stranded.
    return isFavoriteContextCurrent(owner) && (!getFavoriteFailure() || owner.feedbackId >= latestFavoriteFailureId);
  }

  function publishFavoriteFailure(owner, error, generation, saved) {
    latestFavoriteFailureId = owner.feedbackId;
    favoriteFailure = { ...owner, generation, saved, error, message: error?.message || "音乐库读取失败" };
  }

  function getFavoriteFailure() {
    const failure = favoriteFailure;
    return failure && failure.feedbackId === latestFavoriteFailureId && failure.generation === musicLoadGeneration
      && isFavoriteContextCurrent(failure) ? failure : null;
  }

  function clearFavoriteFailure(owner) {
    const failure = favoriteFailure;
    if (!failure || failure.feedbackId > owner.feedbackId || failure.navigation !== owner.navigation
        || failure.foreground !== owner.foreground || failure.selection !== owner.selection
        || failure.account.owner !== owner.account.owner || failure.account.revision !== owner.account.revision) return;
    const current = getFavoriteFailure() === failure;
    favoriteFailure = null;
    if (current && music().status === failure.message) music().status = "";
    view.syncFavoriteFeedback?.();
  }

  function isTrackAccountCurrent(expected) {
    try {
      const account = captureWebAccount();
      return account.owner === expected.owner && account.revision === expected.revision;
    } catch { return false; }
  }

  function isFavoriteContextCurrent(owner) {
    return state.activeView === "music" && isForegroundCurrent(owner) && owner.selection === listSelectionKey()
      && isTrackAccountCurrent(owner.account);
  }

  async function setTrackRating(trackId, rating) {
    const id = String(trackId || "").trim();
    if (!id) return;
    let account;
    try { account = captureWebAccount(); } catch { return; }
    const owner = { navigation: navigationGeneration, foreground: foregroundGeneration,
      webAccountOwner: account.owner, webAccountRevision: account.revision,
      selection: listSelectionKey(), generation: musicLoadGeneration, pendingRead: Boolean(musicLoadRequest),
      feedbackId: ++ratingFeedbackSequence };
    latestRatingUiIntent = owner;
    let result;
    try { result = await writeTrackRating(id, rating, owner); }
    catch (error) {
      const known = favoriteTrackSource(id);
      result = { track: { id, rating: Number(known?.rating || 0) }, error };
    }
    if (!result || !isRatingAccountCurrent(owner)) return;
    const updated = result.track;
    if (!updated) return;
    const previous = music().current?.id === id ? music().current : (music().data?.tracks || []).find(track => track.id === id);
    const changed = Number(previous?.rating || 0) !== Number(updated.rating || 0);
    applyTrackUpdate(updated);
    if (state.activeView !== "music") return;
    const current = isRatingContextCurrent(owner) && latestRatingUiIntent === owner
      && owner.generation === musicLoadGeneration;
    // A confirmed score still updates known copies after navigation. Only its
    // original UI may rebuild the stage; library rows can update in place.
    if (!result.error || changed) view.refreshTrackMetadata(updated, { allowStage: current });
    const reading = musicLoadRequest;
    if (result.error && current && reading && (!changed || !trackMetadataRequiresReload("rating"))) {
      // The save failure is already known. Do not hide it behind an unrelated
      // held read; repair its older snapshot only after that read is accepted.
      void settleRatingListRead(owner, updated).then(accepted => {
        if (accepted) view.refreshTrackMetadata(updated, { allowStage: false });
      }).catch(error => {
        if (isRatingContextCurrent(owner) && latestRatingUiIntent === owner) showError(error);
      });
      const error = new Error(`评分未保存，已保留${Number(updated.rating) ? ` ${updated.rating} 星` : "未评分"}：${result.error.message || "请重试"}`);
      publishRatingFailure(owner, id, error, false);
      throw error;
    }
    if (!await settleRatingListRead(owner, updated)) return;
    if (reading) view.refreshTrackMetadata(updated, { allowStage: current });
    if (result.error) {
      let refreshError = null;
      let errorGeneration = owner.generation;
      if (current && changed && trackMetadataRequiresReload("rating")) {
        const pending = loadMusic({ replaceRoute: true, keepCurrent: true,
          canReportFailure: () => canReportRatingFailure(owner), preserveFavoriteFailure: getFavoriteFailure(),
          preserveRatingFailure: getRatingFailure() });
        const refreshed = musicLoadRequest;
        try { await pending; } catch (failure) { refreshError = failure; }
        // A normal completion clears its request object. Compare its generation
        // and selection after await so a newer read/error keeps the UI.
        if (!refreshed || refreshed.generation !== musicLoadGeneration || refreshed.selection !== listSelectionKey()
            || !isRatingContextCurrent(owner) || !isForegroundCurrent(refreshed)) return;
        if (latestRatingUiIntent !== owner) {
          // A newer confirmed score can be waiting on this same required read.
          // Report its read error, without reviving the older score-save cause.
          if (refreshError && canReportRatingFailure(owner)) {
            publishRatingFailure(owner, id, refreshError, true);
            throw refreshError;
          }
          return;
        }
        errorGeneration = refreshed.generation;
      }
      if (current && errorGeneration === musicLoadGeneration && isRatingContextCurrent(owner) && latestRatingUiIntent === owner) {
        const detail = refreshError ? `；列表刷新失败：${refreshError.message || "请重试"}` : "";
        const error = new Error(`评分未保存，已保留${Number(updated.rating) ? ` ${updated.rating} 星` : "未评分"}：${result.error.message || "请重试"}${detail}`);
        publishRatingFailure(owner, id, error, false);
        throw error;
      }
    } else {
      clearRatingFailure(owner, id);
      // The write is confirmed even if its dependent list read later fails.
      if (isRatingContextCurrent(owner) && latestRatingUiIntent === owner && trackMetadataRequiresReload("rating")) {
        const pending = loadMusic({ replaceRoute: true, keepCurrent: true,
          canReportFailure: () => canReportRatingFailure(owner), preserveFavoriteFailure: getFavoriteFailure(),
          preserveRatingFailure: getRatingFailure() });
        const refreshed = musicLoadRequest;
        try { await pending; } catch (failure) {
          if (canReportRatingFailure(owner) && refreshed?.generation === musicLoadGeneration
              && refreshed.selection === listSelectionKey() && isForegroundCurrent(refreshed)
              && isRatingContextCurrent(owner)) {
            publishRatingFailure(owner, id, failure, true);
            throw failure;
          }
        }
      }
    }
  }

  function isRatingContextCurrent(owner) {
    return state.activeView === "music" && isForegroundCurrent(owner) && owner.selection === listSelectionKey()
      && isRatingAccountCurrent(owner);
  }

  async function settleRatingListRead(owner, updated) {
    if (!isRatingContextCurrent(owner) || latestRatingUiIntent !== owner) return false;
    const reading = musicLoadRequest;
    if (reading) {
      if (reading.navigation !== owner.navigation || reading.foreground !== owner.foreground
          || reading.selection !== owner.selection || reading.generation !== musicLoadGeneration
          || reading.account.owner !== owner.webAccountOwner || reading.account.revision !== owner.webAccountRevision) return false;
      try { await reading.promise; } catch { return false; }
      if (!isRatingContextCurrent(owner) || latestRatingUiIntent !== owner || reading.generation !== musicLoadGeneration) return false;
      applyTrackUpdate(updated);
    }
    if (owner.pendingRead || owner.generation !== musicLoadGeneration) {
      const accepted = lastAcceptedListRead;
      if (!accepted || accepted.generation !== musicLoadGeneration || accepted.navigation !== owner.navigation
          || accepted.selection !== owner.selection || accepted.account.owner !== owner.webAccountOwner
          || accepted.account.revision !== owner.webAccountRevision) return false;
    }
    return isRatingContextCurrent(owner) && latestRatingUiIntent === owner;
  }

  function canReportRatingFailure(owner) {
    const failure = getRatingFailure();
    return isRatingContextCurrent(owner) && (!failure || owner.feedbackId >= failure.feedbackId);
  }

  function publishRatingFailure(owner, trackId, error, saved) {
    ratingErrorStatus = { ...owner, generation: musicLoadGeneration, trackId, error, saved,
      message: error?.message || "评分保存失败" };
  }

  function getRatingFailure() {
    const failure = ratingErrorStatus;
    return failure && failure.generation === musicLoadGeneration && isRatingContextCurrent(failure) ? failure : null;
  }

  function clearRatingFailure(owner, trackId) {
    const failure = ratingErrorStatus;
    if (!failure || latestRatingUiIntent !== owner || failure.trackId !== trackId
        || failure.navigation !== owner.navigation || failure.foreground !== owner.foreground
        || failure.selection !== owner.selection || failure.webAccountOwner !== owner.webAccountOwner
        || failure.webAccountRevision !== owner.webAccountRevision || !isRatingContextCurrent(owner)) return;
    const current = getRatingFailure() === failure;
    ratingErrorStatus = null;
    if (current && music().status === failure.message) music().status = "";
    view.syncFavoriteFeedback?.();
  }

  function isRatingAccountCurrent(owner) {
    try {
      const account = captureWebAccount();
      return account.owner === owner.webAccountOwner && account.revision === owner.webAccountRevision;
    } catch { return false; }
  }

  function writeTrackRating(trackId, rating, owner) {
    const key = JSON.stringify([owner.webAccountOwner, owner.webAccountRevision, trackId]);
    let writes = ratingWrites.get(key);
    if (!writes) {
      if (ratingWrites.size >= 8) return Promise.reject(new Error("评分保存繁忙，请稍后重试"));
      const track = music().current?.id === trackId ? music().current
        : (music().queue || []).find(item => item.id === trackId) || (music().data?.tracks || []).find(item => item.id === trackId);
      writes = { active: null, pending: null, confirmed: track ? { id: trackId, rating: Number(track.rating || 0) } : null };
      ratingWrites.set(key, writes);
    }
    return new Promise(resolve => {
      const job = { rating, owner, resolve };
      if (writes.active) {
        // Scores replace unsent choices for this track. Keep only one physical
        // write and the latest choice so an older commit cannot win later.
        writes.pending?.resolve(null);
        writes.pending = job;
      } else void send(job);
    });

    async function send(job) {
      writes.active = job;
      let error = null;
      try {
        if (!isRatingAccountCurrent(job.owner)) { job.resolve(null); return; }
        const data = await api.setRating(trackId, job.rating);
        if (!isRatingAccountCurrent(job.owner)) { job.resolve(null); return; }
        const rating = data?.track?.rating;
        if (data?.track?.id !== trackId || !Number.isInteger(rating) || rating < 0 || rating > 5) {
          throw new Error("无法确认歌曲评分结果，请刷新后重试");
        }
        writes.confirmed = { id: trackId, rating };
        recordTrackConfirmation(writes.confirmed, job.owner.webAccountOwner, job.owner.webAccountRevision, job.owner);
      } catch (failure) { error = failure; }
      finally {
        const next = writes.pending;
        writes.pending = null;
        job.resolve(!next && isRatingAccountCurrent(job.owner) ? { track: writes.confirmed, error } : null);
        if (next) void send(next);
        else ratingWrites.delete(key);
      }
    }
  }

  // ---------- 下载 ----------
  function downloadTrack(track) {
    if (!track?.downloadUrl) return;
    const link = document.createElement("a");
    link.href = new URL(track.downloadUrl, window.location.href).href;
    link.download = track.fileName || track.title || "music";
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  }

  function downloadPlaylistM3u(playlist) {
    if (!playlist?.id) return;
    const href = playlist.exportUrl || `/api/music/playlists/${encodeURIComponent(playlist.id)}/export.m3u8`;
    const link = document.createElement("a");
    link.href = new URL(href, window.location.href).href;
    link.download = `${playlist.name || "playlist"}.m3u8`;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  }

  // ---------- 模式切换 ----------
  function selectMusicMode(mode, options = {}) {
    ensureMusicState(state);
    beginNavigation();
    view.clearMusicSuggestions();
    music().mode = mode;
    music().activePlaylistId = mode === "playlist" ? options.playlistId || "" : "";
    music().activeSmartPlaylistId = mode === "smart" ? options.smartId || "" : "";
    music().activePlaylist = null;
    music().activeSmartPlaylist = null;
    music().playlistDialogOpen = false;
    music().playlistDialogTrackId = "";
    music().playlistDialogName = "";
    music().query = "";
    music().favorite = mode === "library" ? Boolean(options.favorite) : false;
    if (mode === "library") {
      music().artistId = options.artistId || "all";
      music().albumId = options.albumId || "all";
      music().genre = options.genre || "all";
      if (options.language) music().language = options.language;
    }
    if (mode !== "library") {
      music().artistId = "all";
      music().albumId = "all";
      music().genre = "all";
    }
    loadMusic({ replaceRoute: true, keepCurrent: true }).catch(showError);
  }

  function selectGenre(genre) {
    ensureMusicState(state);
    beginNavigation();
    view.clearMusicSuggestions();
    music().mode = "library";
    music().favorite = false;
    music().activePlaylistId = "";
    music().activeSmartPlaylistId = "";
    music().artistId = "all";
    music().albumId = "all";
    music().query = "";
    music().genre = String(genre || "").trim() || "all";
    loadMusic({ replaceRoute: true, keepCurrent: true }).catch(showError);
  }

  function selectFirstSmartPlaylist() {
    const smart = (music().smartPlaylists || []).find((item) => item?.id);
    if (smart) {
      selectMusicMode("smart", { smartId: smart.id });
      return;
    }
    const navigation = beginNavigation();
    const foreground = foregroundGeneration;
    loadSmartPlaylists()
      .then((loadedCurrent) => {
        if (!loadedCurrent || !isNavigationCurrent(navigation) || foreground !== foregroundGeneration) return;
        const loaded = (music().smartPlaylists || []).find((item) => item?.id);
        if (loaded) selectMusicMode("smart", { smartId: loaded.id });
        else view.refresh();
      })
      .catch(showError);
  }

  async function openPlaylistDialog(trackId = "", batch = null) {
    ensureMusicState(state);
    playlistDialogReturnFocus = document.activeElement?.isConnected ? document.activeElement : null;
    music().playlistDialogOpen = true;
    music().playlistDialogTrackId = trackId || "";
    music().playlistDialogName = "";
    music().playlistDialogBatch = batch;
    if (state.activeView === "music" && !view.refreshPlaylistDialog()) view.refresh();
    if (batch) {
      if (batch.existing && !sideListCacheFresh(music().playlistsLoadedAt)) await loadSelectedTracksPlaylists();
      return;
    }
    const requestedTrackId = music().playlistDialogTrackId;
    const navigation = navigationGeneration;
    const loadedCurrent = await loadPlaylists();
    if (!loadedCurrent || !isNavigationCurrent(navigation)) return;
    // Opening the dialog can replace a still-pending first-screen sidebar read.
    view.refreshSidebarPlaylists("playlists");
    if (music().playlistDialogOpen && !music().playlistDialogBatch && music().playlistDialogTrackId === requestedTrackId) view.refreshPlaylistDialog();
  }

  function orderedSelectedTrackIds(trackIds) {
    const selected = new Set(trackIds);
    return (music().data?.tracks || []).filter(track => selected.delete(track.id)).map(track => track.id);
  }

  function openSelectedTracksPlaylistDialog(trackIds, { existing = false } = {}) {
    if (!canSelectListTracks() || music().playlistDialogOpen) return;
    const ordered = orderedSelectedTrackIds(trackIds);
    if (!ordered.length || ordered.length > MUSIC_PLAYLIST_TRACK_LIMIT) return;
    return openPlaylistDialog("", {
      trackIds: ordered,
      existing,
      navigation: navigationGeneration,
      account: captureWebAccount(),
      pending: false,
      error: ""
    });
  }

  function clearPlaylistDialogState() {
    playlistDialogReturnFocus = null;
    music().playlistDialogOpen = false;
    music().playlistDialogTrackId = "";
    music().playlistDialogName = "";
    music().playlistDialogBatch = null;
  }

  function closePlaylistDialog() {
    if (music().playlistDialogBatch?.pending) return;
    const returnFocus = playlistDialogReturnFocus;
    clearPlaylistDialogState();
    if (state.activeView === "music" && !view.refreshPlaylistDialog({ focus: false })) view.refresh();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }

  // ---------- 歌单 ----------
  function mergeRecoveredPlaylists(playlists, receipts) {
    const merged = new Map(playlists.map(playlist => [playlist.id, playlist]));
    for (const [id, playlist] of receipts) {
      const current = merged.get(id);
      if (!current || String(playlist.updatedAt || "") > String(current.updatedAt || "")) merged.set(id, playlist);
    }
    return [...merged.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
      || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  }

  function invalidatePlaylistCache() {
    playlistMutationRevision += 1;
    music().playlistsLoadedAt = 0;
    sideListGenerations.playlists += 1;
    sideListRequests.playlists?.controller.abort();
    sideListRequests.playlists = null;
  }

  function cancelPlaylistCreationReceiptRead() {
    const read = playlistReceiptRead;
    playlistReceiptRead = null;
    read?.controller.abort();
    playlistReceiptNotice = null;
  }

  function pendingPlaylistCreationReceipts(account) {
    return readPendingPlaylistCreations(account).filter(({ key }) => !creatingPlaylists.has(key));
  }

  function getPlaylistCreationRecovery() {
    try {
      const account = captureWebAccount();
      return {
        count: pendingPlaylistCreationReceipts(account).length,
        reading: Boolean(playlistReceiptRead && isPlaylistAccountCurrent(playlistReceiptRead.account)),
        notice: playlistReceiptNotice && isPlaylistAccountCurrent(playlistReceiptNotice.account) ? playlistReceiptNotice.text : ""
      };
    } catch { return { count: 0, reading: false, notice: "" }; }
  }

  function playlistCreationRejected(error) {
    const status = error?.statusCode ?? error?.status;
    return status >= 400 && status < 500 && ![401, 403, 408].includes(status) && error?.code !== "ACCOUNT_CHANGED";
  }

  async function submitPlaylistCreation(body, { account = captureWebAccount(), method = "createPlaylist", m3uFingerprint } = {}) {
    const key = body.idempotencyKey || newPlaylistCreationKey();
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    const pendingImport = m3uFingerprint && readPendingPlaylistCreations(account).some(record => record.key === key);
    cancelPlaylistCreationReceiptRead();
    creatingPlaylists.add(key);
    updatePendingPlaylistCreation(account, key, true, m3uFingerprint);
    view.refreshPlaylistCreationRecovery?.();
    try {
      const data = await api[method]({ ...body, idempotencyKey: key });
      if (typeof data?.playlist?.id !== "string" || !data.playlist.id) throw new TypeError("未收到有效的歌单创建回执。");
      updatePendingPlaylistCreation(account, key, false);
      return data;
    } catch (error) {
      const status = error?.statusCode ?? error?.status;
      if (pendingImport && status === 409 && error?.code !== "ACCOUNT_CHANGED") {
        throw new Error(`${error.message}。可先核对歌单创建回执。`, { cause: error });
      }
      if (playlistCreationRejected(error)) updatePendingPlaylistCreation(account, key, false);
      if (error instanceof TypeError) throw new Error("歌单创建回执尚未确认，可在资料库核对。", { cause: error });
      throw error;
    } finally {
      creatingPlaylists.delete(key);
      if (state.activeView === "music" && isForegroundCurrent(request) && isPlaylistAccountCurrent(account)) {
        view.refreshPlaylistCreationRecovery?.();
      }
    }
  }

  async function recoverPlaylistCreations() {
    if (state.activeView !== "music" || playlistReceiptRead) return;
    const account = captureWebAccount();
    const pending = pendingPlaylistCreationReceipts(account);
    if (!pending.length) return;
    const read = { navigation: navigationGeneration, foreground: foregroundGeneration, account,
      mutation: playlistMutationRevision, controller: new AbortController() };
    const ownsRead = () => playlistReceiptRead === read && state.activeView === "music" && isForegroundCurrent(read)
      && read.mutation === playlistMutationRevision && isPlaylistAccountCurrent(account);
    playlistReceiptRead = read;
    playlistReceiptNotice = null;
    view.refreshPlaylistCreationRecovery?.();
    const receipts = new Map();
    const importSummaries = new Map();
    const confirmedKeys = new Set();
    let removed = 0;
    try {
      for (const { key } of pending) {
        let data;
        try {
          const signal = AbortSignal.any([read.controller.signal, AbortSignal.timeout(5000)]);
          data = await api.getPlaylistCreationReceipt(key, signal);
        } catch (error) {
          if (!ownsRead()) return;
          if ((error?.statusCode ?? error?.status) === 410) {
            confirmedKeys.add(key);
            removed += 1;
          }
          continue;
        }
        if (!ownsRead()) return;
        const playlist = data?.playlist;
        if (typeof playlist?.id !== "string" || !playlist.id || typeof playlist.name !== "string" || !playlist.name) continue;
        confirmedKeys.add(key);
        receipts.set(playlist.id, playlist);
        const summary = data.importSummary;
        if (Number.isSafeInteger(summary?.matched) && summary.matched >= 0 && Number.isSafeInteger(summary?.missing) && summary.missing >= 0) {
          importSummaries.set(playlist.id, summary);
        }
      }
      if (!ownsRead()) return;
      for (const key of confirmedKeys) updatePendingPlaylistCreation(account, key, false);
      for (const [signature, intent] of pendingM3uImports) {
        if (confirmedKeys.has(intent.key)) pendingM3uImports.delete(signature);
      }
      if (receipts.size) {
        const merged = mergeRecoveredPlaylists(music().playlists || [], receipts);
        for (const playlist of merged) {
          if (receipts.has(playlist.id)) receipts.set(playlist.id, playlist);
        }
        music().playlists = merged;
        music().playlistsLoadedAt = 0;
        view.refreshSidebarPlaylists("playlists");
        void loadPlaylists(AbortSignal.timeout(5000), undefined, { account, receiptSummaries: receipts });
      }
      const remaining = pendingPlaylistCreationReceipts(account).length;
      const only = receipts.size === 1 ? receipts.values().next().value : null;
      const summary = only && importSummaries.get(only.id);
      const confirmed = only ? `已查回「${only.name}」。${summary ? `匹配 ${formatNumberSafe(summary.matched)} 首，缺失 ${formatNumberSafe(summary.missing)} 项。` : ""}`
        : receipts.size ? `已查回 ${receipts.size} 份歌单。` : "";
      const gone = removed ? `有 ${removed} 份原歌单已删除。` : "";
      const unconfirmed = remaining ? `还有 ${remaining} 份歌单回执待确认，可稍后再核对。` : "";
      playlistReceiptNotice = { account, text: confirmed + gone + unconfirmed };
    } finally {
      if (playlistReceiptRead === read) {
        playlistReceiptRead = null;
        if (state.activeView === "music" && isForegroundCurrent(read) && isPlaylistAccountCurrent(account)) {
          view.refreshPlaylistCreationRecovery?.();
        }
      }
    }
  }

  async function createPlaylistFromDialog() {
    const name = String(music().playlistDialogName || "").trim();
    if (!name) return null;
    const batch = music().playlistDialogBatch;
    if (batch) return batch.existing ? null : createPlaylistFromSelection(batch, name);
    const trackId = music().playlistDialogTrackId || "";
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    closePlaylistDialog();
    music().status = "正在创建歌单";
    let data;
    try {
      data = await submitPlaylistCreation({ name, ...(trackId ? { trackIds: [trackId] } : {}) });
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return null;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return data.playlist || null;
    const loadedCurrent = await loadPlaylists();
    if (!loadedCurrent || !isForegroundCurrent(request)) return data.playlist || null;
    if (data.playlist?.id) {
      music().mode = "playlist";
      music().activePlaylistId = data.playlist.id;
      music().favorite = false;
      music().query = "";
      await loadMusic({ replaceRoute: true, keepCurrent: true });
    } else {
      view.refresh();
    }
    return data.playlist || null;
  }

  function ownsSelectedTracksPlaylistDialog(batch) {
    if (state.activeView !== "music" || music().playlistDialogBatch !== batch || !isNavigationCurrent(batch.navigation)) return false;
    return isPlaylistAccountCurrent(batch.account);
  }

  function isPlaylistAccountCurrent(expected) {
    try {
      const account = captureWebAccount();
      return account.revision === expected.revision && (!expected.owner || account.owner === expected.owner);
    } catch { return false; }
  }

  async function loadSelectedTracksPlaylists() {
    const batch = music().playlistDialogBatch;
    if (!batch?.existing || batch.loading || batch.pending || !ownsSelectedTracksPlaylistDialog(batch)) return;
    batch.loading = true;
    batch.loadError = "";
    view.refreshPlaylistDialog();
    try {
      const signal = AbortSignal.timeout(PLAYLIST_BATCH_TIMEOUT_MS);
      const loaded = await loadPlaylists(signal, undefined, { account: batch.account, rejectErrors: true });
      if (!ownsSelectedTracksPlaylistDialog(batch)) return;
      if (signal.aborted) throw new Error("歌单加载超时，请重试");
      if (!loaded && !sideListCacheFresh(music().playlistsLoadedAt)) throw new Error("歌单加载已中断，请重试");
      if (loaded) view.refreshSidebarPlaylists("playlists");
    } catch (error) {
      if (ownsSelectedTracksPlaylistDialog(batch)) batch.loadError = error.message || "歌单加载失败，请重试";
    } finally {
      batch.loading = false;
      if (ownsSelectedTracksPlaylistDialog(batch)) view.refreshPlaylistDialog();
    }
  }

  async function addSelectedTracksToPlaylist(batch, playlist) {
    if (!batch.existing || batch.loading || batch.loadError || batch.pending || !ownsSelectedTracksPlaylistDialog(batch)) return;
    batch.pending = true;
    batch.targetId = playlist.id;
    batch.error = "";
    view.refreshPlaylistDialog();
    let receipt;
    try {
      receipt = await api.addTracksToPlaylist(playlist.id, batch.trackIds, AbortSignal.timeout(PLAYLIST_BATCH_TIMEOUT_MS));
      const counts = [receipt?.addedCount, receipt?.alreadyPresentCount, receipt?.unavailableCount];
      if (receipt?.ok !== true || counts.some(count => !Number.isSafeInteger(count) || count < 0)
          || counts.reduce((total, count) => total + count, 0) !== batch.trackIds.length) {
        throw new Error("未收到完整的歌单保存结果，请重试");
      }
    } catch (error) {
      if (ownsSelectedTracksPlaylistDialog(batch)) {
        batch.pending = false;
        batch.error = error.name === "TimeoutError" ? "加入歌单超时，请重试" : error.message || "加入歌单失败，请重试";
        view.refreshPlaylistDialog();
      }
      return;
    }
    if (isPlaylistAccountCurrent(batch.account)) invalidatePlaylistCache();
    if (!ownsSelectedTracksPlaylistDialog(batch)) return;
    batch.pending = false;
    closePlaylistDialog();
    view.trackSelectionPlaylistAdded(playlist, receipt);
    const loaded = await loadPlaylists(undefined, undefined, { account: batch.account });
    if (!loaded || !isNavigationCurrent(batch.navigation) || !isPlaylistAccountCurrent(batch.account)) return;
    view.refreshSidebarPlaylists("playlists");
    if (receipt.addedCount && music().mode === "playlist" && music().activePlaylistId === playlist.id) {
      await loadMusic({ replaceRoute: true, keepCurrent: true });
    }
  }

  async function createPlaylistFromSelection(batch, name) {
    if (batch.pending || !ownsSelectedTracksPlaylistDialog(batch)) return null;
    batch.pending = true;
    batch.error = "";
    view.refreshPlaylistDialog();
    let playlist;
    try {
      if (batch.creation?.name !== name) batch.creation = { name, idempotencyKey: newPlaylistCreationKey() };
      ({ playlist } = await submitPlaylistCreation({ ...batch.creation, trackIds: batch.trackIds }, { account: batch.account }));
      if (!playlist?.id) throw new Error("未收到歌单保存结果");
    } catch (error) {
      if (ownsSelectedTracksPlaylistDialog(batch)) {
        batch.pending = false;
        batch.error = error.message || "创建歌单失败，请重试";
        view.refreshPlaylistDialog();
      }
      return null;
    }
    if (isPlaylistAccountCurrent(batch.account)) invalidatePlaylistCache();
    if (!ownsSelectedTracksPlaylistDialog(batch)) return playlist;
    music().playlists = [playlist, ...(music().playlists || []).filter(item => item.id !== playlist.id)];
    view.refreshSidebarPlaylists("playlists");
    batch.pending = false;
    closePlaylistDialog();
    view.trackSelectionPlaylistSaved?.(playlist, batch.trackIds.length);
    return playlist;
  }

  async function saveQueueAsPlaylist() {
    const trackIds = queueTrackIds();
    if (!trackIds.length) {
      music().status = "播放队列为空";
      view.refresh();
      return null;
    }
    const name = window.prompt("歌单名称", defaultQueuePlaylistName());
    const clean = String(name || "").trim();
    if (!clean) return null;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    music().status = "正在保存播放队列";
    view.refresh();
    let data;
    try {
      data = await submitPlaylistCreation({
        name: clean,
        description: "从播放队列保存",
        trackIds
      });
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return null;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return data.playlist || null;
    const loadedCurrent = await loadPlaylists();
    if (!loadedCurrent || !isForegroundCurrent(request)) return data.playlist || null;
    if (data.playlist?.id) {
      music().mode = "playlist";
      music().activePlaylistId = data.playlist.id;
      music().favorite = false;
      music().query = "";
      music().artistId = "all";
      music().albumId = "all";
      music().genre = "all";
      await loadMusic({ replaceRoute: true, keepCurrent: true });
    } else {
      music().status = "播放队列已保存";
      view.refresh();
    }
    return data.playlist || null;
  }

  async function importPlaylistM3uFromPrompt() {
    const value = window.prompt("输入 .m3u/.m3u8 文件路径，或粘贴 #EXTM3U 内容", "");
    const source = String(value || "").trim();
    if (!source) return null;
    const account = captureWebAccount();
    const signature = JSON.stringify([account.owner, account.revision, source]);
    const m3uFingerprint = fingerprintM3uSource(source);
    let intent = pendingM3uImports.get(signature);
    if (!intent) {
      const saved = readPendingPlaylistCreations(account).find(record => record.m3uFingerprint === m3uFingerprint);
      intent = { key: saved?.key || newPlaylistCreationKey(), running: false };
    }
    if (intent.running || creatingPlaylists.has(intent.key)) return null;
    pendingM3uImports.set(signature, intent);
    intent.running = true;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    music().status = "正在导入 M3U 歌单";
    view.refresh();
    const body = source.includes("\n") || source.toUpperCase().startsWith("#EXTM3U")
      ? { content: source }
      : { path: source };
    let data;
    try {
      data = await submitPlaylistCreation({ ...body, idempotencyKey: intent.key }, { account, method: "importM3u", m3uFingerprint });
      pendingM3uImports.delete(signature);
    } catch (error) {
      if (playlistCreationRejected(error)) pendingM3uImports.delete(signature);
      if (isForegroundCurrent(request) && isPlaylistAccountCurrent(account)) throw error;
      return null;
    } finally { intent.running = false; }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request) || !isPlaylistAccountCurrent(account)) return data.playlist || null;
    const loadedCurrent = await loadPlaylists(undefined, undefined, { account });
    if (!loadedCurrent || !isForegroundCurrent(request) || !isPlaylistAccountCurrent(account)) return data.playlist || null;
    if (data.playlist?.id) {
      const summary = data.importSummary || {};
      music().status = `已导入歌单：匹配 ${formatNumberSafe(summary.matched || 0)} 首，缺失 ${formatNumberSafe(summary.missing || 0)} 项`;
      music().mode = "playlist";
      music().activePlaylistId = data.playlist.id;
      music().favorite = false;
      music().query = "";
      await loadMusic({ replaceRoute: true, keepCurrent: true });
    } else {
      view.refresh();
    }
    return data.playlist || null;
  }

  async function editActivePlaylist() {
    const playlist = music().activePlaylist;
    if (!playlist?.id) return null;
    const name = window.prompt("歌单名称", playlist.name || "");
    if (name === null) return null;
    const cleanName = String(name || "").trim();
    if (!cleanName) return null;
    const description = window.prompt("歌单说明", playlist.description || "");
    if (description === null) return null;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    let data;
    try {
      data = await api.updatePlaylist(playlist.id, {
        name: cleanName,
        description: String(description || "").trim()
      });
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return null;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return data.playlist || null;
    music().activePlaylist = data.playlist || music().activePlaylist;
    const loadedCurrent = await loadPlaylists();
    if (!loadedCurrent || !isForegroundCurrent(request)) return data.playlist || null;
    await loadMusic({ replaceRoute: true, keepCurrent: true });
    return data.playlist || null;
  }

  async function addTrackToPlaylistTarget(playlistId) {
    const trackId = music().playlistDialogTrackId;
    const playlist = (music().playlists || []).find((item) => item.id === playlistId);
    if (!playlist?.id) return;
    const batch = music().playlistDialogBatch;
    if (batch) return addSelectedTracksToPlaylist(batch, playlist);
    if (!trackId) return;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    closePlaylistDialog();
    music().status = `正在加入「${playlist.name}」`;
    try {
      await api.addTrackToPlaylist(playlist.id, { trackId });
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return;
    music().status = `已加入「${playlist.name}」`;
    const loadedCurrent = await loadPlaylists();
    if (!loadedCurrent || !isForegroundCurrent(request)) return;
    if (music().mode === "playlist" && music().activePlaylistId === playlist.id) {
      await loadMusic({ replaceRoute: true, keepCurrent: true });
    } else {
      view.refreshLibrarySidebars();
    }
  }

  async function removeTrackFromActivePlaylist(trackId) {
    const playlistId = music().activePlaylistId;
    if (!playlistId) return;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    try {
      await api.removeTrackFromPlaylist(playlistId, trackId);
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return;
    music().status = "已移出歌单";
    await loadMusic({ replaceRoute: true, keepCurrent: true });
  }

  async function removeSelectedTracksFromPlaylist(playlistId, trackIds, onSaved) {
    if (!canSelectListTracks() || music().mode !== "playlist" || music().activePlaylist?.id !== playlistId) return;
    const requested = orderedSelectedTrackIds(trackIds);
    if (!requested.length || requested.length > MUSIC_PLAYLIST_TRACK_LIMIT) return;
    const account = captureWebAccount();
    const navigation = navigationGeneration;
    const selection = listSelectionKey();
    const ownsList = () => state.activeView === "music" && isNavigationCurrent(navigation)
      && selection === listSelectionKey() && isPlaylistAccountCurrent(account);
    let receipt;
    try {
      receipt = await api.removeTracksFromPlaylist(playlistId, requested, AbortSignal.timeout(PLAYLIST_BATCH_TIMEOUT_MS));
      const counts = [receipt?.removedCount, receipt?.alreadyAbsentCount];
      if (receipt?.ok !== true || counts.some(count => !Number.isSafeInteger(count) || count < 0)
          || counts[0] + counts[1] !== requested.length) {
        throw new Error("未收到完整的歌单保存结果，请重试");
      }
    } catch (error) {
      if (ownsList()) throw error;
      return;
    }
    if (isPlaylistAccountCurrent(account)) invalidatePlaylistCache();
    if (!ownsList()) return;
    onSaved(receipt);
    await loadMusic({ replaceRoute: true, keepCurrent: true });
  }

  async function deleteActivePlaylist() {
    const playlist = music().activePlaylist;
    if (!playlist?.id) return;
    if (!window.confirm(`删除歌单「${playlist.name}」？歌曲文件不会被删除。`)) return;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    try {
      await api.deletePlaylist(playlist.id);
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return;
    }
    invalidatePlaylistCache();
    if (!isForegroundCurrent(request)) return;
    music().mode = "library";
    music().activePlaylistId = "";
    music().activePlaylist = null;
    music().query = "";
    await loadMusic({ replaceRoute: true, keepCurrent: true });
  }

  async function clearHistory() {
    if (!window.confirm("清空最近播放记录？播放进度和收藏会保留。")) return;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    try {
      await api.clearHistory();
    } catch (error) {
      if (isForegroundCurrent(request)) throw error;
      return;
    }
    if (!isForegroundCurrent(request)) return;
    await loadMusic({ replaceRoute: true, keepCurrent: true });
  }

  async function startMusicRescan() {
    ensureMusicState(state);
    if (state.activeView !== "music" || music().rescanning) return;
    const request = { navigation: navigationGeneration, foreground: foregroundGeneration };
    const ownsForeground = () => state.activeView === "music" && isForegroundCurrent(request);
    const rootText = (music().summary?.roots || music().data?.summary?.roots || [])
      .map((root) => root.path)
      .filter(Boolean)
      .join("\n") || "D:\\Music";
    music().rescanning = true;
    setRequestStatus(request, "正在启动音乐库刷新");
    view.refresh();
    try {
      await api.runScript({
        scriptId: "music-library-rescan",
        options: { roots: rootText, limit: 0, dryRun: false }
      });
      if (!ownsForeground()) return;
      settleRequestStatus(request, "音乐库刷新已启动，后台作业完成后会自动更新。");
      router.openAdminScript("music-library-rescan");
    } catch (error) {
      if (ownsForeground()) settleRequestStatus(request, error?.message || "音乐库刷新启动失败");
    } finally {
      music().rescanning = false;
      if (ownsForeground()) view.refresh();
      else {
        settleRequestStatus(request, "");
        if (state.activeView === "music") view.syncMusicRescanControls?.();
      }
    }
  }

  // ---------- 进度保存 ----------
  function reportPlayedOnce({ reclaim = true } = {}) {
    // Every explicit play can reclaim ownership from another document. The
    // original played receipt remains stable across pause/resume and retries.
    if (reclaim) void refreshProgressClock();
    const record = captureProgressRecord(null, "play");
    const reportKey = record ? `${playReportSession}:${record.trackId}` : "";
    if (!record || music().playReportedTrackId === record.trackId) return;
    playedReport ||= createMusicPlayedReport(progressSession);
    progressWriter.reportPlayed({ ...record, ...playedReport, reportKey, session: playReportSession });
  }

  function captureProgressRecord(positionOverride = null, activity = "") {
    if (activity && progressHidden?.departed) return null;
    const track = music().current;
    const audio = player.getAudio();
    if (!track || !audio) return null;
    const currentTime = positionOverride === null && !audio.ended ? player.progressPosition() : 0;
    if (currentTime === null) return null;
    const account = captureWebAccount();
    const previous = progressHidden?.account;
    if (previous && (previous.owner !== account.owner || previous.revision !== account.revision)) return null;
    const record = {
      trackId: track.id,
      webAccountOwner: account.owner,
      webAccountRevision: account.revision,
      positionMs: positionOverride === null
        ? Math.round((Number.isFinite(currentTime) ? currentTime : 0) * 1000)
        : Number(positionOverride || 0),
      durationMs: Math.round((Number.isFinite(audio.duration) ? audio.duration : 0) * 1000) || track.durationMs || 0
    };
    // visibilitychange may be the last opportunity to flush, or the start of
    // hours of listening. Resume delivery only, never a new owner claim.
    if (activity && progressHidden?.source && progressSession && !progressHidden.resumed) {
      if (activity !== "play" && progressHidden.session === playReportSession && progressHidden.positionMs === record.positionMs) return null;
      progressHidden.resumed = true;
      progressWriter.resume();
    }
    const captured = progressSession?.trackId === track.id ? progressSession.capture(record) : record;
    resumePositions.remember(captured);
    return captured;
  }

  function cancelProgressClock() {
    progressClockRequest?.controller.abort();
    progressClockRequest = null;
  }

  function checkProgressAccount(record) {
    const account = captureWebAccount();
    if (account.owner !== record.webAccountOwner || account.revision !== record.webAccountRevision) {
      throw Object.assign(new Error("账号已切换，请重新操作"), { code: "ACCOUNT_CHANGED", statusCode: 409 });
    }
  }

  async function refreshProgressClock() {
    const trackId = music().current?.id;
    if (!trackId || progressHidden || typeof api.claimProgressSession !== "function") return;
    const account = captureWebAccount();
    if (progressClockRequest?.trackId === trackId && progressClockRequest.session === playReportSession
        && progressClockRequest.webAccountOwner === account.owner && progressClockRequest.webAccountRevision === account.revision) return;
    cancelProgressClock();
    const request = { trackId, session: playReportSession, controller: new AbortController(),
      webAccountOwner: account.owner, webAccountRevision: account.revision };
    progressClockRequest = request;
    try {
      const data = await api.claimProgressSession(trackId, progressSession?.id, request.controller.signal);
      if (progressClockRequest !== request || request.controller.signal.aborted || progressHidden
          || request.session !== playReportSession || music().current?.id !== trackId) return;
      checkProgressAccount(request);
      const next = createMusicProgressSession(trackId, "", data?.progressSessionStartedAt, data?.progressSessionId);
      if (!next) return;
      if (next.id !== progressSession?.id) progressSession = next;
      progressClaimRequired = false;
      saveProgressSoon(null, { immediate: true });
    } catch {
      // Retain the captured owner; a failed refresh must not relabel old work.
    } finally {
      if (progressClockRequest === request) progressClockRequest = null;
    }
  }

  function flushProgressKeepalive(positionOverride = null, { background = false } = {}) {
    if (progressHidden?.departed) return;
    cancelProgressClock();
    progressClaimRequired = true;
    const record = captureProgressRecord(positionOverride);
    const source = progressHidden?.source || progressSession;
    const account = progressHidden?.account || (music().current && captureWebAccount());
    progressHidden = { departed: !background, account, source, session: playReportSession, positionMs: record?.positionMs, resumed: false };
    progressWriter.flushKeepalive(record);
  }

  function resumeProgress({ visibilityOnly = false, hidden = false } = {}) {
    if (visibilityOnly && progressHidden?.departed) return;
    if (hidden) {
      if (progressHidden) progressHidden.departed = false;
      else progressHidden = { resumed: true };
      return;
    }
    progressHidden = null;
    progressWriter.resume();
  }

  function saveProgressSoon(positionOverride = null, { immediate = false } = {}) {
    const record = captureProgressRecord(positionOverride, "progress");
    if (!record) return;
    const elapsed = Date.now() - lastProgressSavedAt;
    const delay = Math.max(700, 10000 - Math.max(0, elapsed));
    progressWriter.save(record, { immediate, delayMs: delay });
  }

  // ---------- 恢复上次播放 ----------
  function playbackAccount() {
    try { return captureWebAccount(); } catch { return null; }
  }

  function hasIdleQueue(account) {
    return Boolean(account && idleQueueAccount && idleQueueAccount.revision === account.revision
      && (!idleQueueAccount.owner || idleQueueAccount.owner === account.owner));
  }

  function savePlaybackQueueEdit() {
    queueEditRevision += 1;
    dismissQueueOrderFailure();
    const account = playbackAccount();
    if (!account) return;
    if (!music().current) idleQueueAccount = account.owner || music().queue.length ? account : null;
    if (!music().queue.length) queuePlaylistId = "";
    writeMusicQueuePreference(account.owner, music().queue, music().current?.id || "", queuePlaylistId);
  }

  function applySavedPlaybackQueue(saved, account) {
    const tracksById = new Map((music().data?.tracks || []).map(track => [track.id, track]));
    music().queue = saved.tracks.map(track => tracksById.get(track.id) || normalizeQueueTrack(track));
    idleQueueAccount = account;
    queuePlaylistId = saved.playlistId;
  }

  async function restoreLastTrack(owner) {
    const navigation = navigationGeneration;
    const foreground = foregroundGeneration;
    const account = playbackAccount();
    const isCurrent = () => navigation === navigationGeneration && foreground === foregroundGeneration
      && (!owner || isMusicLoadCurrent(owner));
    if (!isCurrent() || !account || music().current || music().loading || music().openingTrackId || hasIdleQueue(account)) return;
    if (!account.owner && !canRestoreLastTrack()) return;
    const preference = capturePlaybackPreference(account.owner);
    if (!preference) return;
    const { saved } = preference;
    const queue = music().queue;
    const restoreGuard = () => {
      const currentAccount = playbackAccount();
      return isCurrent() && music().queue === queue && !hasIdleQueue(currentAccount)
        && currentAccount?.owner === account.owner && currentAccount.revision === account.revision
        && preference.isCurrent();
    };
    if (account.owner && !saved.currentId) {
      applySavedPlaybackQueue(saved, account);
      view.refreshQueueSurface();
      return;
    }
    const trackId = account.owner ? saved.currentId : String(saved.trackId || "").trim();
    if (!account.owner) {
      if (!trackId || restoreAttemptKey === trackId) return;
      restoreAttemptKey = trackId;
    }
    try {
      await openTrack(trackId, {
        autoplay: false, skipRoute: true, restoreGuard, restoreOwner: owner,
        savedPlaybackQueue: account.owner ? saved : null,
        prependSavedTrack: !account.owner && saved.track?.id === trackId
      });
    } catch (error) {
      if (!restoreGuard()) return;
      const missing = [404, 410].includes(error?.status);
      if (account.owner) {
        if (missing) saved.tracks = withoutQueueTrack(saved.tracks, trackId);
        applySavedPlaybackQueue(saved, account);
        if (missing) savePlaybackQueueEdit();
      } else if (missing) {
        music().queue = withoutQueueTrack(queue, trackId);
        writeLastTrackPreference({});
      } else {
        restoreAttemptKey = "";
      }
      music().status = emptyMusicMessage(music().data?.total || music().queue.length);
      if (account.owner) view.refreshQueueSurface();
    }
  }

  function canRestoreLastTrack() {
    if (music().current || music().loading || music().openingTrackId) return false;
    if (music().mode !== "home") return false;
    return !music().query
      && music().artistId === "all"
      && music().albumId === "all"
      && music().genre === "all"
      && !music().favorite
      && !music().activePlaylistId
      && !music().activeSmartPlaylistId;
  }

  function rememberLastTrack(track) {
    if (!track?.id) return;
    const account = playbackAccount();
    if (!account) return;
    if (account.owner) {
      writeMusicQueuePreference(account.owner, music().queue, track.id, queuePlaylistId);
      return;
    }
    writeLastTrackPreference({
      trackId: track.id,
      track: compactTrack(track),
      updatedAt: new Date().toISOString()
    });
  }

  // ---------- 文本 / 路由辅助（供视图层复用）----------
  function musicListParams() {
    const params = new URLSearchParams();
    if (music().mode === "playlist" && music().activePlaylistId) params.set("playlist", music().activePlaylistId);
    if (music().mode === "smart" && music().activeSmartPlaylistId) params.set("smart", music().activeSmartPlaylistId);
    if (music().query && !isLocalTrackSearch(music().mode)) params.set("q", music().query);
    if (music().artistId && music().artistId !== "all") params.set("artist", music().artistId);
    if (music().albumId && music().albumId !== "all") params.set("album", music().albumId);
    if (music().genre && music().genre !== "all") params.set("genre", music().genre);
    if (music().language && music().language !== "all") params.set("language", music().language);
    if (music().sort && music().sort !== "album") params.set("sort", music().sort);
    if (music().favorite) params.set("favorite", "1");
    return params;
  }

  function currentMusicTitle() {
    if (music().mode === "home") return "发现";
    if (music().mode === "report") return "听歌报告";
    if (music().mode === "artists") return "歌手浏览";
    if (music().mode === "albums") return "专辑浏览";
    if (music().mode === "history") return "最近播放";
    if (music().mode === "playlist") return music().activePlaylist?.name || "歌单";
    if (music().mode === "smart") return music().activeSmartPlaylist?.name || "智能歌单";
    if (music().favorite) return "我喜欢";
    if (music().genre && music().genre !== "all") return music().genre;
    if (music().albumId && music().albumId !== "all") {
      return music().albums.find((album) => album.id === music().albumId)?.title || "专辑";
    }
    if (music().artistId && music().artistId !== "all") {
      return music().artists.find((artist) => artist.id === music().artistId)?.name || "歌手";
    }
    if (music().language && music().language !== "all") return `${music().language}音乐`;
    return "全部歌曲";
  }

  function currentMusicMeta() {
    const total = music().data?.total ?? music().queue.length;
    const count = `${formatNumberSafe(total || 0)} 首`;
    if (music().mode === "home") return `${count} · 快速入口`;
    if (music().mode === "report") return `${formatNumberSafe(music().data?.counts?.plays || 0)} 次播放 · 听歌统计`;
    if (music().mode === "artists") return `${formatNumberSafe(music().data?.total || 0)} 位歌手`;
    if (music().mode === "albums") return `${formatNumberSafe(music().data?.total || 0)} 张专辑`;
    if (music().mode === "playlist") return `${count} · 自建歌单`;
    if (music().mode === "smart") return `${count} · ${music().activeSmartPlaylist?.description || "动态规则"}`;
    if (music().mode === "history") return `${count} · 按最近播放排序`;
    if (music().data?.relevance) {
      const visible = Number(music().data?.tracks?.length || 0);
      return visible && visible < Number(total || 0)
        ? `${formatNumberSafe(visible)} 首 · ${count.replace(" 首", " 个文件")} · 按匹配度`
        : `${count} · 按匹配度`;
    }
    if (music().favorite) return `${count} · 收藏歌曲`;
    if (music().language && music().language !== "all") return `${count} · ${music().language}歌手`;
    if (music().genre && music().genre !== "all") return `${count} · 风格`;
    return `${count} · ${sortLabelSafe(music().sort)}`;
  }

  function emptyMusicMessage(total) {
    if (total) return "";
    if (music().mode === "home") return "这里还没有音乐，先运行“刷新音乐库”。";
    if (music().mode === "report") return "还没有听歌统计，先播放几首歌。";
    if (music().mode === "history") return "还没有最近播放，先听一首歌。";
    if (music().mode === "playlist") return "这个歌单还没有歌曲，先从右侧当前歌曲加入。";
    if (music().mode === "smart") return "这个智能歌单当前没有匹配歌曲。";
    if (music().genre && music().genre !== "all") return "这个风格下没有歌曲。";
    if (music().favorite) return "还没有收藏歌曲。";
    return "这里还没有音乐，先运行“刷新音乐库”。";
  }

  function musicRouteOverrides() {
    return {
      view: "music",
      musicMode: music().mode || "home",
      musicPlaylistId: music().mode === "playlist" ? music().activePlaylistId || "" : "",
      musicSmartId: music().mode === "smart" ? music().activeSmartPlaylistId || "" : "",
      musicArtistId: music().artistId && music().artistId !== "all" ? music().artistId : "",
      musicAlbumId: music().albumId && music().albumId !== "all" ? music().albumId : "",
      musicGenre: music().genre && music().genre !== "all" ? music().genre : "",
      musicLanguage: music().language && music().language !== "all" ? music().language : "",
      musicTrackId: "",
      musicQuery: music().query || "",
      musicSort: music().sort || "album",
      musicArtistSort: music().artistSort || "count",
      musicAlbumSort: music().albumSort || "updated",
      musicFavorite: Boolean(music().favorite)
    };
  }

  // 视图层需要 formatNumber / sortLabel 做展示，这里用轻量本地实现避免循环依赖
  function formatNumberSafe(value) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return "0";
    return num.toLocaleString("zh-CN");
  }

  function sortLabelSafe(sort) {
    return {
      album: "按专辑",
      artist: "按歌手",
      title: "按歌名",
      duration: "按时长",
      played: "最近播放",
      favorite: "收藏优先",
      rating: "按评分"
    }[sort] || "按专辑";
  }

  function defaultQueuePlaylistName() {
    const date = new Date();
    return `播放队列 ${date.getMonth() + 1}-${date.getDate()}`;
  }

  return {
    getListReadFailure,
    retryListRead,
    isListReplacementPending,
    beginNavigation,
    cancelPendingRequests,
    isNavigationCurrent,
    loadMusic,
    loadPlaylists,
    loadSmartPlaylists,
    openTrack,
    openTrackFromList,
    queueTrackNext,
    appendTrackToQueue,
    canSelectListTracks,
    appendSelectedTracksToQueue,
    moveQueueTrack,
    removeTrackFromQueue,
    clearQueueAfterCurrent,
    togglePlayback,
    setPlayback,
    setPlaybackSpeed,
    setSleepTimer,
    toggleShuffleMode,
    cycleRepeatMode,
    playAdjacent,
    selectMusicMode,
    selectGenre,
    selectFirstSmartPlaylist,
    openPlaylistDialog,
    openSelectedTracksPlaylistDialog,
    loadSelectedTracksPlaylists,
    closePlaylistDialog,
    createPlaylistFromDialog,
    getPlaylistCreationRecovery,
    recoverPlaylistCreations,
    cancelPlaylistCreationReceiptRead,
    saveQueueAsPlaylist,
    importPlaylistM3uFromPrompt,
    editActivePlaylist,
    addTrackToPlaylistTarget,
    removeTrackFromActivePlaylist,
    removeSelectedTracksFromPlaylist,
    deleteActivePlaylist,
    clearHistory,
    startMusicRescan,
    toggleFavorite,
    getFavoriteFailure,
    getRatingFailure,
    getQueueOrderFailure,
    dismissQueueOrderFailure,
    setTrackRating,
    downloadTrack,
    downloadPlaylistM3u,
    restoreLastTrack,
    canRestoreLastTrack,
    applyTrackUpdate,
    sideListCacheFresh,
    persistPlaylistQueueOrder,
    reportPlayedOnce,
    saveProgressSoon,
    flushProgressKeepalive,
    resumeProgress,
    claimProgressOwner: refreshProgressClock,
    // 文本 / 路由辅助（供视图层 import）
    currentMusicTitle,
    currentMusicMeta,
    emptyMusicMessage,
    musicRouteOverrides,
    musicListParams
  };
}
