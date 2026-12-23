import { deleteJson as deleteMusicApiJson, fetchJson as fetchMusicApiJson, postJson as postMusicApiJson, putJson as putMusicApiJson } from "../../js/api.js?v=assets-bb5b49de7182";
import { accountPayloadOwner, captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner } from "../../js/account-owner.js";
import { absoluteUrl } from "../../js/image.js?v=assets-bb5b49de7182";
import { formatBytes, formatCompact, formatNumber } from "../../js/format.js";
import { buildTrackVersionGroups, createTrackVersionGrouping, findTrackVersionGroup, getTrackVersionInfo } from "./track-versions.js?v=assets-bb5b49de7182";
import { createMusicSearchController } from "./music-search-controller.js?v=assets-bb5b49de7182";
import { createMusicSheets } from "./music-sheets.js?v=assets-bb5b49de7182";
import { createMusicHomeView } from "./music-home-view.js?v=assets-bb5b49de7182";
import { createMusicPlaylistView } from "./music-playlist-view.js?v=assets-bb5b49de7182";
import { createMusicAutoCollectionView } from "./music-auto-collection-view.js?v=assets-bb5b49de7182";
import { createMusicHistoryActionsView } from "./music-history-actions-view.js?v=assets-bb5b49de7182";
import { createMusicListRequestBuilder } from "./music-list-request.js?v=assets-bb5b49de7182";
import { createMusicListPagination } from "./music-list-pagination.js?v=assets-bb5b49de7182";
import { createMusicBatchQueue, newPlaylistCreationKey } from "./music-batch-queue.js?v=assets-bb5b49de7182";
import { createMusicPlaylistReceipts } from "./music-playlist-receipts.js";
import { openMusicQueueSearch } from "./music-queue-search.js?v=assets-bb5b49de7182";
import { openMusicQueuePosition } from "./music-queue-position.js?v=assets-bb5b49de7182";
import { createMusicCatalogueRequests } from "./music-catalogue-requests.js?v=assets-bb5b49de7182";
import { createMusicCatalogueRefresh } from "./music-catalogue-refresh.js?v=assets-bb5b49de7182";
import { createMusicLibraryView } from "./music-library-view.js?v=assets-bb5b49de7182";
import { createMusicLibrarySort } from "./music-library-sort.js?v=assets-bb5b49de7182";
import { createMusicControlFocus } from "./music-control-focus.js";
import { createMusicTrackPreferences } from "./music-track-preferences.js?v=assets-bb5b49de7182";
import { createMusicCollectionView, musicLoadMoreText } from "./music-collection-view.js?v=assets-bb5b49de7182";
import { createMusicProgressWriter } from "./music-progress-writer.js?v=assets-bb5b49de7182";
import { createMusicProgressSession, createMusicPlayedReport } from "./progress-session.js?v=assets-bb5b49de7182";
import { captureMusicProgressOwner, createMusicResumePositions, sendMusicProgress } from "./progress-transport.js?v=assets-bb5b49de7182";
import { createMusicAudioSourceStore } from "./music-audio-source.js?v=assets-bb5b49de7182";
import {
  DEFAULT_MODE,
  DEFAULT_SORT,
  SLEEP_AFTER_CURRENT,
  PLAYBACK_SPEED_OPTIONS,
  emptySearchOverview,
  emptySearchRecovery,
  createDuplicateTrackAccumulator,
  selectTrackByVersionStrategy,
  shuffleTrackQueue,
  versionStrategyLabel,
  normalizeMode,
  normalizeSearchScope,
  emptyLyricSearch,
  normalizeAlbumSort,
  normalizeSort,
  formatClock,
  formatSeconds,
  shortDate,
  defaultPlaylistName,
  defaultQueuePlaylistName,
  playLabel,
  repeatLabel,
  nextRepeat,
  normalizeSleepTimerMinutes,
  readVolumePreference,
  writeVolumePreference,
  readSearchHistoryPreference,
  readFadeSecondsPreference,
  writeFadeSecondsPreference,
  normalizeFadeSeconds,
  readGaplessPreference,
  writeGaplessPreference,
  readCrossfadeSecondsPreference,
  writeCrossfadeSecondsPreference,
  normalizeCrossfadeSeconds,
  readPlaybackSpeedPreference,
  writePlaybackSpeedPreference,
  normalizePlaybackSpeed,
  playbackSpeedLabel,
  readRepeatPreference,
  writeRepeatPreference,
  readShufflePreference,
  writeShufflePreference,
  ratingLabel,
  compactTrack,
  readResumeQueuePreference,
  writeResumeQueuePreference,
  readRememberVersionChoicesPreference,
  readVersionStrategyPreference,
  readVersionPreferencesPreference,
  writeVersionPreferencesPreference,
  pruneVersionPreferences,
  readPlaybackQueuePreference,
  writePlaybackQueuePreference,
  clearPlaybackQueuePreference,
  readLastTrackPreference,
  writeLastTrackPreference
} from "./music-state.js?v=assets-bb5b49de7182";

export { selectTrackByVersionStrategy, shuffleTrackQueue } from "./music-state.js?v=assets-bb5b49de7182";

const DEFAULT_LIMIT = 80;
const AUTO_COLLECTION_LIMIT = 300;
const SAVED_QUEUE_LIMIT = 300;
const LYRIC_PAGE_SIZE = 180;
const DEFAULT_COVER_URL = "./assets/music/default-cover-v1.jpg?v=20260730-music-palette-ui-42";

export function createMusicViews(deps) {
  const {
    els,
    getActiveUrl,
    setActiveBottom,
    showView,
    replaceViewParams
  } = deps;

  const savedGapless = readGaplessPreference();
  const savedCrossfadeSeconds = readCrossfadeSecondsPreference();

  const state = {
    mode: DEFAULT_MODE,
    dashboard: true,
    searchScope: "all",
    query: "",
    collectionQuery: "",
    sort: DEFAULT_SORT,
    artistSort: "count",
    albumSort: "updated",
    favorite: false,
    smartId: "",
    smartPlaylists: [],
    smartPlaylist: null,
    playlists: [],
    playlist: null,
    playlistId: "",
    artistId: "",
    albumId: "",
    genre: "",
    language: "",
    data: null,
    summary: null,
    current: null,
    lyrics: { lines: [], raw: "" },
    queue: [],
    prevId: "",
    nextId: "",
    loading: false,
    loadingMore: false,
    loadingMoreFailed: false,
    hasMore: false,
    status: "",
    playing: false,
    searchOpen: false,
    searchReturn: null,
    libraryFiltersOpen: false,
    libraryFilterScrollTop: 0,
    sortSheetOpen: false,
    historyActionsOpen: false,
    fullscreen: false,
    fullPanel: "cover",
    lyricFollowPaused: false,
    queueOpen: false,
    queueManageOpen: false,
    playlistSheetOpen: false,
    sleepSheetOpen: false,
    playbackSheetOpen: false,
    settingsOpen: false,
    settingsSection: "",
    trackActionId: "",
    playlistActionTrackId: "",
    repeat: readRepeatPreference(),
    shuffle: readShufflePreference(),
    volume: readVolumePreference(),
    playbackSpeed: readPlaybackSpeedPreference(),
    fadeSeconds: readFadeSecondsPreference(),
    gapless: savedGapless && !savedCrossfadeSeconds,
    crossfadeSeconds: savedGapless ? 0 : savedCrossfadeSeconds,
    resumeQueue: readResumeQueuePreference(),
    rememberVersionChoices: readRememberVersionChoicesPreference(),
    versionPreferences: readVersionPreferencesPreference(),
    versionStrategy: readVersionStrategyPreference(),
    searchFavorite: false,
    searchLyrics: false,
    searchMinRating: 0,
    searchQuality: "",
    searchHistory: readSearchHistoryPreference(),
    searchOverview: emptySearchOverview(),
    lyricSearch: emptyLyricSearch(),
    searchRecovery: emptySearchRecovery(),
    searchSuggestions: [],
    searchSuggestionQuery: "",
    searchSuggestionIndex: -1,
    searchSuggestionLoading: false,
    searchCollapsedGroups: new Set(),
    searchExpandedVersionGroups: new Set(),
    sleepMinutes: 0,
    sleepUntil: 0,
    playReportedTrackId: "",
    restoreAttemptKey: "",
    mediaSessionTrackId: "",
    pendingCurrentReveal: false
  };
  const { musicListPath, musicListQuery } = createMusicListRequestBuilder({
    autoCollectionLimit: AUTO_COLLECTION_LIMIT,
    defaultLimit: DEFAULT_LIMIT,
    defaultSort: DEFAULT_SORT,
    state
  });

  let audio = null;
  let audioPlayback = null;
  const audioEventTargets = new WeakSet();
  const audioSourceStore = createMusicAudioSourceStore({ fetchImpl: (...args) => window.fetch(...args) });
  let playReportSession = 0;
  let progressSession = null;
  let progressClaimRequired = false;
  let currentPlaybackUrl = "";
  let playedReport = null;
  let progressClockRequest = null;
  let progressHidden = false;
  const resumePositions = createMusicResumePositions();
  const writeProgress = (record, played, keepalive = false) => sendMusicProgress(record, played, keepalive).then(receipt => {
    resumePositions.confirm(record, receipt);
    return receipt;
  });
  const progressWriter = createMusicProgressWriter({
    send: writeProgress,
    sendKeepalive(record, played) { return writeProgress(record, played, true); },
    onError(error, record) {
      if (error?.code === "MUSIC_PROGRESS_SESSION_EXPIRED" && record) {
        resumePositions.expire(record);
        if (record.trackId === state.current?.id && record.activeUrl === currentPlaybackUrl
            && record.progressSessionId === progressSession?.id) void refreshProgressClock();
      } else if (["MUSIC_PROGRESS_QUEUE_FULL", "MUSIC_PLAYED_QUEUE_FULL", "MUSIC_PROGRESS_KEEPALIVE_FULL", "MUSIC_PROGRESS_CAPACITY"].includes(error?.code)) state.status = error.message;
    },
    onPlayed(record) {
      if (record.session === playReportSession && state.current?.id === record.trackId && record.activeUrl === currentPlaybackUrl) {
        state.playReportedTrackId = record.trackId;
      }
    }
  });
  let lyricRaf = 0;
  let lyricForcePending = false;
  const lyricTimesByLines = new WeakMap();
  const lyricPagesByContainer = new WeakMap();
  let progressBindings = [];
  const mountedTrackLists = new WeakMap();
  const mountedSearchTrackLists = new WeakMap();
  const searchVersionGroupingByTracks = new WeakMap();
  const duplicateSearchPages = new WeakMap();
  let mountedQueueList = null;
  let queueSearch = null;
  let queuePosition = null;
  let playbackRowsGeneration = 0;
  let playbackRowsKey = "";
  let currentLyricIndex = -1;
  let mediaSessionInstalled = false;
  let sleepTimerTimeout = 0;
  let sleepTimerInterval = 0;
  let pendingSearchFocus = null;
  let mountedSearchController = null;
  let collectionSearchRequest = null;
  let collectionSearchError = "";
  let collectionDataOwner = null;
  let lyricSearchController = null;
  let mountedSearchToken = 0;
  let audioFadeToken = 0;
  let crossfadeToken = 0;
  let crossfadeOutgoingAudio = null;
  let gaplessPreloadAudio = null;
  let gaplessPreloadTrackId = "";
  let gaplessPreloadActiveUrl = "";
  let gaplessPreloadAccount = null;
  let gaplessHandoffPending = false;
  let moduleActive = false;
  let musicRenderGeneration = 0;
  let playlistMutationGeneration = 0;
  const playlistOrderWrites = new Map();
  let openTrackGeneration = 0;
  let pendingTrackSelection = 0;
  let trackAudioPreparation = null;
  const trackPreferenceBindings = new WeakMap();
  let trackPreferenceUiIntent = 0;
  let trackPreferenceError = null;
  let playbackSettingsSession = null;
  let miniFullscreenSession = null;
  let mountedMusicShell = null;
  let mountedFullPlayer = null;
  let musicRenderGuard = null;
  let batchListOwner = null;
  let playbackQueueOwner = null;
  let queueEditOwner = null;
  let previewQueue = null;
  const batchQueue = createMusicBatchQueue({
    isCurrent: ownsBatchList,
    appendTracks: appendBatchTracks,
    createPlaylist: createPlaylistFromBatch,
    listPlaylists: listPlaylistsForBatch,
    addToPlaylist: addTracksToPlaylistFromBatch,
    openPlaylist: playlist => openPlaylistSearchMatch({ kind: "user", item: playlist }),
    defaultPlaylistName,
    formatNumber
  });
  const trackPreferences = createMusicTrackPreferences({
    send: (owner, id, field, value) => fetchMusicApiJson(owner.sourceUrl,
      `/api/music/tracks/${encodeURIComponent(id)}/${field}`, {
        method: "POST", body: { [field]: value }, timeoutMs: 0, accountScope: owner.accountScope
      })
  });
  let routeControlFocus = null;
  const controlFocus = createMusicControlFocus({
    getActiveUrl,
    getStateKey: () => JSON.stringify([
      musicRouteParams(), state.searchOpen, state.searchScope,
      state.searchFavorite, state.searchLyrics, state.searchMinRating, state.searchQuality,
      state.libraryFiltersOpen, state.sortSheetOpen, state.fullscreen, state.playbackSheetOpen,
      state.queueOpen, state.playlistSheetOpen, state.sleepSheetOpen
    ]),
    isActive: () => moduleActive,
    resolveTarget: resolveMusicControlFocusTarget
  });
  const { loadSmartPlaylists, loadPlaylists, publishPlaylistReceipts } = createMusicCatalogueRequests({
    fetchJson, getActiveUrl, isActive: () => moduleActive, state,
    selectedSmartPlaylist, selectedPlaylist,
    refreshMusicCatalogueUi: (kind, options) => refreshMusicCatalogueUi(kind, options)
  });
  const playlistReceipts = createMusicPlaylistReceipts({
    getActiveUrl, request: fetchJson, newKey: newPlaylistCreationKey,
    refresh: refreshPlaylistReceiptUi, publish: publishPlaylistReceipts, formatNumber
  });
  const { cancelPending: cancelMusicPagination, loadMoreTracks } = createMusicListPagination({
    state,
    getActiveUrl,
    isActive: () => moduleActive,
    musicListQuery,
    fetchJson,
    collapseDuplicateTracks,
    render: renderMusicUiPreservingSearch,
    setLoadingState: setMusicPaginationLoadingState,
    appendPage: appendMusicTrackPage,
    replaceQueue: replacePreviewQueue
  });
  const {
    clearSearchHistory,
    closeSearch,
    commitMusicSearch,
    disposePendingWork: disposeMusicSearchPendingWork,
    handleSearchSuggestionKeydown,
    pauseSearchForComposition,
    rememberSearchQuery,
    removeSearchHistoryQuery,
    scheduleLiveSearch,
    scheduleSearchSuggestions
  } = createMusicSearchController({
    abortMountedSearch: () => mountedSearchController?.abort(),
    activateSearchSuggestion,
    els,
    getActiveUrl,
    normalizeSearchComparison,
    refreshMountedSearchResults,
    refreshMountedSearchSuggestions,
    refreshMountedSearchUi,
    searchPlaylistMatches,
    state,
    updateListParams
  });
  const {
    closePlaylistActions,
    closeTrackActions,
    openTrackActions,
    renderPlaylistActionsBackdrop,
    renderPlaylistActionsSheet,
    renderSettingsBackdrop,
    renderSettingsSheet,
    renderSleepTimerSheet,
    renderTrackActionsBackdrop,
    renderTrackActionsSheet
  } = createMusicSheets({
    bindTrackPreference,
    playTrackFromList,
    addTrackToPlaylist,
    appendTrackToQueue,
    attachSheetDismissSwipe,
    closeSettings,
    createPlaylistFromPrompt,
    downloadTrack,
    els,
    getActiveUrl,
    iconButton,
    queueTrackNext,
    rememberPlaybackQueue,
    currentPlaylistForAction,
    removeTrackFromCurrentPlaylist,
    renderCover,
    renderPlaylistReceiptPanel,
    renderSheetHandle,
    renderShell,
    scheduleGaplessPreload,
    setCrossfadeSeconds,
    setFadeSeconds,
    setGaplessPlayback,
    setPlaybackSpeed,
    setPlaybackTransitionMode,
    setSleepTimer,
    setVolume,
    sleepTimerActive,
    sleepTimerText,
    state,
    symbolButton,
    toggleFavorite,
    trackMeta,
    updateListParams
  });
  const {
    closeLibrarySort,
    renderLibrarySortBackdrop,
    renderLibrarySortSheet,
    renderMusicSort
  } = createMusicLibrarySort({
    isFocusedLibraryView: () => focusedLibraryView?.isFocusedLibraryView?.() || false,
    beginFocus: beginMusicControlFocus,
    renderShell,
    restoreFocus: restoreLibraryControlFocus,
    setMusicSymbol,
    state,
    symbolButton,
    updateListParams
  });
  const {
    isHomeView,
    renderControls,
    renderLibraryHeader,
    renderPlaylists,
    renderQuickAccess,
    renderRecentListening,
    renderSearchLauncher,
    renderSmartPlaylists,
    renderTabs
  } = createMusicHomeView({
    createPlaylistFromPrompt,
    formatCompact,
    formatNumber,
    locateCurrentTrack,
    musicMeta,
    musicTitle,
    openSettings,
    openTrack,
    renderCover,
    renderMusicSort,
    selectedSmartPlaylist,
    state,
    togglePlayback,
    updateListParams
  });
  const focusedLibraryView = createMusicLibraryView({
    formatNumber,
    locateCurrentTrack,
    openFacetFilters,
    playVisibleCollection,
    renderMusicSort,
    state,
    symbolButton,
    updateListParams
  });
  const collectionView = createMusicCollectionView({
    formatNumber,
    loadMoreTracks,
    locateCurrentTrack,
    messageBox,
    playVisibleCollection,
    renderCover,
    renderMusicSort,
    selectedAlbum,
    selectedArtist,
    setMusicSymbol,
    state,
    symbolButton,
    updateListParams
  });
  const {
    isPlaylistDetailView,
    renderPlaylistEmpty,
    renderPlaylistHero,
    renderPlaylistListHeader
  } = createMusicPlaylistView({
    currentPlaylistForAction,
    deleteCurrentPlaylist,
    editCurrentPlaylist,
    formatNumber,
    locateCurrentTrack,
    playVisibleCollection,
    setMusicSymbol,
    selectedPlaylist,
    state,
    symbolButton,
    updateListParams
  });
  const {
    closeHistoryActions,
    renderHistoryActionsBackdrop,
    renderHistoryActionsSheet,
    renderHistoryManagement
  } = createMusicHistoryActionsView({
    captureHistoryAction: () => {
      const generation = musicRenderGeneration;
      const sourceUrl = getActiveUrl();
      const accountOwner = captureAccountOwner(sourceUrl);
      return () => moduleActive && generation === musicRenderGeneration
        && getActiveUrl() === sourceUrl && state.mode === "history"
        && isAccountOwnerCurrent(accountOwner);
    },
    deleteJson,
    getActiveUrl,
    loadSmartPlaylists,
    renderSheetHandle,
    renderShell,
    setMusicSymbol,
    state,
    symbolButton
  });
  const {
    isAutoCollectionView,
    renderAutoCollectionEmpty,
    renderAutoCollectionHero,
    renderAutoCollectionListHeader
  } = createMusicAutoCollectionView({
    formatNumber,
    locateCurrentTrack,
    playVisibleCollection,
    renderHistoryManagement,
    setMusicSymbol,
    selectedSmartPlaylist,
    state,
    symbolButton,
    updateListParams
  });

  const { refreshMusicCatalogueUi } = createMusicCatalogueRefresh({
    state, els, isActive: () => moduleActive,
    renderShell, renderMusicUiPreservingSearch,
    renderLibraryHeader, renderQuickAccess, renderRecentListening,
    renderPlaylists, renderSmartPlaylists,
    renderAutoCollectionHero, renderPlaylistHero, collectionView,
    renderPlaylistSheet, renderPlaylistActionsSheet,
    musicTitle, musicMeta,
    updatePlaybackUi() {
      const owner = mountedMusicShell;
      if (ownsMusicShell(owner)) owner.playbackToggle = owner.shell.querySelector("[data-music-playback-toggle]");
      updatePlaybackUi();
    }
  });

  installLifecycle();

  async function musicJsonRequest(request, sourceUrl, path, options) {
    const read = trackPreferences.startRead();
    let handedOff = false;
    try {
      const data = await request(sourceUrl, path, options);
      const owner = trackPreferences.owner(sourceUrl, accountPayloadOwner(data) || captureAccountOwner(sourceUrl));
      trackPreferences.preparePayload(data, owner, read);
      handedOff = true;
      return data;
    } finally {
      // Hand the read lease through the caller's immediate await continuation,
      // which installs the DTO or rejects its route. No pending read is retained.
      if (handedOff) queueMicrotask(() => queueMicrotask(() => trackPreferences.finishRead(read)));
      else trackPreferences.finishRead(read);
    }
  }

  function fetchJson(sourceUrl, path, options) {
    return musicJsonRequest(fetchMusicApiJson, sourceUrl, path, options);
  }

  function postJson(sourceUrl, path, body) {
    return musicJsonRequest(postMusicApiJson, sourceUrl, path, body);
  }

  function putJson(sourceUrl, path, body) {
    return musicJsonRequest(putMusicApiJson, sourceUrl, path, body);
  }

  function deleteJson(sourceUrl, path) {
    return musicJsonRequest(deleteMusicApiJson, sourceUrl, path);
  }

  function collapseDuplicateTracks(tracks, sourceData = null, incoming = tracks) {
    const sourceUrl = getActiveUrl();
    const rawPrefix = sourceData?.rawTracks;
    const cached = duplicateSearchPages.get(rawPrefix);
    const reuse = cached && cached.sourceUrl === sourceUrl && isAccountOwnerCurrent(cached.account)
      && cached.visible === sourceData.tracks && cached.rawLength === rawPrefix.length;
    const session = reuse ? cached : {
      sourceUrl, account: captureAccountOwner(sourceUrl),
      accumulator: createDuplicateTrackAccumulator(), sources: new Map()
    };
    // Retire the accumulator from the previous prefix before advancing it.
    if (reuse) duplicateSearchPages.delete(rawPrefix);
    const added = reuse ? incoming : tracks;
    for (const track of added) if (track?.id) session.sources.set(track.id, track);
    const visible = session.accumulator.append(added);
    for (const track of visible) trackPreferences.inherit(track, session.sources.get(track.id) || track);
    session.visible = visible;
    session.rawLength = tracks.length;
    duplicateSearchPages.set(tracks, session);
    return visible;
  }

  function reconcileTrackPreferences() {
    const rawTracks = state.data?.rawTracks;
    let hasDuplicatePage = duplicateSearchPages.has(rawTracks);
    for (const track of [state.current, ...(state.queue || []), ...(state.data?.tracks || []), ...(rawTracks || [])]) {
      if (!track) continue;
      const favorite = hasDuplicatePage && track.favorite;
      const rating = hasDuplicatePage && track.rating;
      trackPreferences.refresh(track);
      if (hasDuplicatePage && (!Object.is(favorite, track.favorite) || !Object.is(rating, track.rating))) {
        duplicateSearchPages.delete(rawTracks);
        hasDuplicatePage = false;
      }
    }
  }

  function bindTrackPreference(track, node, update) {
    node.dataset.musicPreferenceBinding = "1";
    trackPreferenceBindings.set(node, { track, update });
  }

  async function renderMusicList(params = {}, renderGuard = null) {
    playlistReceipts.cancel();
    musicRenderGuard = renderGuard;
    const focusIntent = routeControlFocus;
    routeControlFocus = null;
    controlFocus.retain(focusIntent);
    let routeCurrent = () => false;
    const previousList = batchListOwner;
    try {
      retireBatchList();
      ownsBatchPlaybackQueue();
      cancelMusicPagination();
      mountedSearchController?.abort();
      cancelCollectionSearch();
      collectionSearchError = "";
      moduleActive = true;
      const generation = ++musicRenderGeneration;
      const activeUrl = getActiveUrl();
      const initialSelection = openTrackGeneration;
      const initialPlaybackSession = playReportSession;
      const isCurrent = () => moduleActive && generation === musicRenderGeneration
        && getActiveUrl() === activeUrl && (!renderGuard || renderGuard());
      isCurrent.signal = renderGuard?.signal;
      const isListCurrent = () => isCurrent() && openTrackGeneration === initialSelection
        && playReportSession === initialPlaybackSession;
      isListCurrent.signal = renderGuard?.signal;
      ensureAudio();
      applyRouteParams(params);
      // A new list cannot inherit the last page's rows or pagination cursor.
      const sameSource = previousList?.sourceUrl === activeUrl && isAccountOwnerCurrent(previousList.account);
      if (!sameSource || previousList.key !== batchListKey()) {
        state.data = null;
        state.hasMore = false;
        state.loading = true;
        state.status = "正在读取音乐库";
        collectionDataOwner = null;
        state.trackActionId = "";
        state.playlist = null;
        if (!sameSource || !previousList.library || state.mode !== "library" || state.query) clearIdlePreview();
      }
      routeCurrent = () => isCurrent() && !isCurrent.signal?.aborted;
      controlFocus.bind(focusIntent, routeCurrent);
      setActiveBottom("music");
      els.viewKicker.textContent = "本地音乐";
      els.viewTitle.textContent = musicTitle();
      els.viewMeta.textContent = state.status || "正在读取";
      els.viewContent.className = "content-list music-mobile-content";
      renderShell();
      const openedTrackId = String(params.trackId || "").trim();
      const deferPlaylists = state.mode === "library" && !state.query;
      const tracks = loadMusic(isListCurrent);
      const playlists = () => Promise.all([loadPlaylists(isCurrent), loadSmartPlaylists(isCurrent)]);
      // Give the library list priority over the server's smart playlist counts.
      // Playlist navigation and searches still load their supporting data immediately.
      await Promise.all([
        tracks.then(() => restoreMusicPlayback(openedTrackId, isListCurrent, isCurrent)),
        deferPlaylists ? tracks.then(playlists) : playlists()
      ]);
    } catch (error) {
      controlFocus.cancel(focusIntent);
      throw error;
    } finally {
      if (routeCurrent()) controlFocus.finish(focusIntent);
      else controlFocus.cancel(focusIntent);
    }
  }

  async function restoreMusicPlayback(openedTrackId, isListCurrent, isCurrent) {
    if (!isListCurrent()) return;
    if (openedTrackId && state.current?.id !== openedTrackId) {
      await openTrack(openedTrackId, { autoplay: false, renderGuard: isCurrent, fromList: true });
      return;
    }
    const queueRestore = restorePlaybackQueue(isCurrent);
    const restoringSelection = openTrackGeneration;
    await queueRestore;
    if (!isCurrent() || openTrackGeneration !== restoringSelection) return;
    await restoreLastTrack(isCurrent);
  }

  function applyRouteParams(params = {}) {
    state.mode = normalizeMode(params.mode);
    state.dashboard = !["0", "false", "no"].includes(String(params.dashboard || "").trim().toLowerCase());
    state.query = String(params.query || params.q || "").trim();
    state.searchScope = normalizeSearchScope(params.searchScope || params.scope, state.mode);
    state.sort = normalizeSort(params.sort);
    state.artistSort = String(params.artistSort || "count") === "name" ? "name" : "count";
    state.albumSort = normalizeAlbumSort(params.albumSort);
    state.favorite = ["1", "true", "yes"].includes(String(params.favorite || params.fav || "").trim().toLowerCase());
    state.searchFavorite = ["1", "true", "yes"].includes(String(params.searchFavorite || "").trim().toLowerCase());
    state.searchLyrics = ["1", "true", "yes"].includes(String(params.searchLyrics || params.lyrics || "").trim().toLowerCase());
    state.searchMinRating = Number(params.searchMinRating || params.minRating || 0) >= 4 ? 4 : 0;
    state.searchQuality = String(params.searchQuality || params.quality || "").trim().toLowerCase() === "lossless" ? "lossless" : "";
    state.smartId = String(params.smartId || params.smart || "").trim();
    state.playlistId = String(params.playlistId || params.playlist || "").trim();
    state.artistId = String(params.artistId || params.artist || "").trim();
    state.albumId = String(params.albumId || params.album || "").trim();
    state.genre = String(params.genre || params.musicGenre || "").trim();
    state.language = String(params.language || params.musicLanguage || "").trim();
    if (state.smartId) {
      state.mode = "smart";
      state.favorite = false;
      state.playlistId = "";
    }
    if (state.playlistId) {
      state.mode = "playlist";
      state.favorite = false;
      state.smartId = "";
    }
    if (state.favorite) state.mode = "library";
    if (state.mode === "artists") state.searchScope = "artists";
    else if (state.mode === "albums") state.searchScope = "albums";
    else if (state.mode !== "library") state.searchScope = "all";
    state.collectionQuery = collectionScope() ? state.query : "";
    if (collectionScope()) {
      state.query = "";
      state.searchOpen = false;
    }
    if (!["library", "artists", "albums"].includes(state.mode)) {
      state.artistId = "";
      state.albumId = "";
      state.genre = "";
      state.language = "";
    }
    if (!state.query || state.mode !== "library") resetSearchFilters();
  }

  async function loadMusic(renderGuard = null) {
    retireBatchList();
    cancelMusicPagination();
    const requestUrl = getActiveUrl();
    const { mode, query, collectionQuery } = state;
    const isSearchCurrent = () => requestUrl === getActiveUrl() && state.mode === mode && state.query === query
      && (mode !== "smart" || state.collectionQuery === collectionQuery)
      && (!renderGuard || renderGuard());
    const unifiedSearch = state.mode === "library" && Boolean(state.query);
    const lyricOnlySearch = unifiedSearch && state.searchScope === "lyrics";
    const playlistOnlySearch = unifiedSearch && state.searchScope === "playlists";
    state.searchOverview = unifiedSearch
      ? { ...emptySearchOverview(), loading: true }
      : emptySearchOverview();
    state.lyricSearch = unifiedSearch && ["all", "lyrics"].includes(state.searchScope)
      ? { ...emptyLyricSearch(), loading: true }
      : emptyLyricSearch();
    if (lyricOnlySearch) {
      state.loading = false;
      state.status = "";
      state.data = { ...(state.data || {}), query: state.query, tracks: [], rawTracks: [], rawLoaded: 0, total: 0, hasMore: false };
      renderShell();
      await loadLyricSearchResults(renderGuard, { limit: 40 });
      return;
    }
    if (playlistOnlySearch) {
      state.loading = false;
      state.status = "";
      state.data = { ...(state.data || {}), query: state.query, tracks: [], rawTracks: [], rawLoaded: 0, total: 0, hasMore: false };
      renderShell();
      if (!searchPlaylistMatches(state.query).length) await loadSearchRecovery(state.query, renderGuard?.signal);
      return;
    }
    state.loading = true;
    state.status = "正在读取音乐库";
    renderShell();
    let sections;
    try {
      const tracks = fetchJson(requestUrl, musicListPath(), { timeoutMs: 18000, signal: renderGuard?.signal });
      sections = startComprehensiveSearch(requestUrl, renderGuard?.signal);
      const data = await tracks;
      const account = accountPayloadOwner(data) || captureAccountOwner(requestUrl);
      const isCurrent = () => isSearchCurrent() && isAccountOwnerCurrent(account);
      isCurrent.signal = renderGuard?.signal;
      if (!isCurrent()) return;
      validateCollectionSearch(data);
      applyLoadedMusicData(data);
      els.viewTitle.textContent = musicTitle();
      els.viewMeta.textContent = musicMeta(data);
      renderShell();
      if (unifiedSearch) {
        await Promise.all([
          loadSearchOverview(isCurrent, { request: sections?.overview, signal: sections?.signal }),
          ["all", "lyrics"].includes(state.searchScope)
            ? loadLyricSearchResults(isCurrent, state.searchScope === "lyrics" ? { limit: 40 }
              : { limit: 4, request: sections?.lyrics, signal: sections?.signal })
            : Promise.resolve()
        ]);
      }
    } catch (error) {
      if (!isSearchCurrent()) return;
      state.loading = false;
      state.status = error?.message || "音乐库读取失败";
      if (!state.data) clearIdlePreview();
      if (collectionQuery && mode === "smart") collectionSearchError = state.status;
      renderShell();
    } finally {
      sections?.release();
    }
  }

  function applyLoadedMusicData(data = {}, { keepQueue = false } = {}) {
    const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
    const visibleTracks = state.mode === "library" && state.query ? collapseDuplicateTracks(rawTracks) : rawTracks;
    state.data = ["artists", "albums"].includes(state.mode)
      ? data
      : { ...data, tracks: visibleTracks, rawTracks, rawLoaded: rawTracks.length };
    state.summary = data.summary || state.summary;
    state.smartPlaylist = data.smartPlaylist || selectedSmartPlaylist();
    state.playlist = data.playlist || selectedPlaylist();
    const sourceUrl = getActiveUrl();
    const account = accountPayloadOwner(data) || captureAccountOwner(sourceUrl);
    batchListOwner = { sourceUrl, account, key: batchListKey(), library: state.mode === "library" && !state.query,
      playlist: state.mode === "playlist" && Boolean(state.playlistId) };
    if (!keepQueue && !["artists", "albums"].includes(state.mode) && !state.query
      && !(state.mode === "smart" && state.collectionQuery)) replacePreviewQueue(visibleTracks);
    const scope = collectionScope();
    collectionDataOwner = scope ? { scope, sourceUrl, account, query: state.mode === "smart" ? state.collectionQuery : "" } : null;
    state.hasMore = Boolean(data.hasMore);
    if (keepQueue && pendingTrackSelection) return;
    state.loading = false;
    state.status = state.mode === "artists"
      ? (Array.isArray(data.artists) && data.artists.length ? "" : "没有匹配的歌手")
      : state.mode === "albums"
        ? (Array.isArray(data.albums) && data.albums.length ? "" : "没有匹配的专辑")
        : (visibleTracks.length ? "" : focusedLibraryView.emptyMessage());
  }

  function fetchSearchOverview(requestUrl, query, signal) {
    const artistParams = new URLSearchParams({ limit: "4", q: query, sort: "count" });
    const albumParams = new URLSearchParams({ limit: "6", q: query, sort: "updated" });
    return Promise.allSettled([
      fetchJson(requestUrl, `/api/music/artists?${artistParams}`, {
        timeoutMs: 12000,
        signal
      }),
      fetchJson(requestUrl, `/api/music/albums?${albumParams}`, {
        timeoutMs: 12000,
        signal
      })
    ]);
  }

  function fetchSearchLyrics(requestUrl, query, limit, offset, signal) {
    const params = new URLSearchParams({ q: query, limit: String(limit), offset: String(offset) });
    return fetchJson(requestUrl, `/api/music/lyrics/search?${params}`, { timeoutMs: 12000, signal });
  }

  function startComprehensiveSearch(requestUrl, routeSignal) {
    const query = String(state.query || "").trim();
    if (state.mode !== "library" || state.searchScope !== "all" || !query || routeSignal?.aborted) return null;
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort();
    routeSignal?.addEventListener("abort", abort, { once: true });
    const overview = fetchSearchOverview(requestUrl, query, signal);
    const lyrics = fetchSearchLyrics(requestUrl, query, 4, 0, signal);
    // A secondary read can settle while the primary songs are still pending.
    // The consumer handles its error only if the primary result is accepted.
    lyrics.catch(() => {});
    return { overview, lyrics, signal, release() {
      routeSignal?.removeEventListener("abort", abort);
      abort();
    } };
  }

  async function loadSearchOverview(renderGuard = null, options = {}) {
    const query = String(state.query || "").trim();
    if (state.mode !== "library" || !query) {
      state.searchOverview = emptySearchOverview();
      return;
    }
    const requestUrl = getActiveUrl();
    const signal = options.signal || renderGuard?.signal;
    const [artistResult, albumResult] = await (options.request || fetchSearchOverview(requestUrl, query, signal));
    if (signal?.aborted || getActiveUrl() !== requestUrl || (renderGuard && !renderGuard())) return;
    if (state.mode !== "library" || state.query !== query) return;
    const artistData = currentSearchData(artistResult.status === "fulfilled" ? artistResult.value : null);
    const albumData = currentSearchData(albumResult.status === "fulfilled" ? albumResult.value : null);
    state.searchOverview = {
      loading: false,
      artists: Array.isArray(artistData?.artists) ? artistData.artists : [],
      albums: Array.isArray(albumData?.albums) ? albumData.albums : [],
      artistTotal: Number(artistData?.total || 0),
      albumTotal: Number(albumData?.total || 0),
      error: !artistData && !albumData ? "分类结果暂时不可用" : ""
    };
    if (options.mounted) refreshMountedSearchUi();
    else renderShell();
  }

  function currentSearchData(data) {
    const account = accountPayloadOwner(data);
    return !account || isAccountOwnerCurrent(account) ? data : null;
  }

  async function loadSearchRecovery(query, signal = null) {
    const value = String(query || "").trim();
    if (!value || state.mode !== "library") {
      state.searchRecovery = emptySearchRecovery();
      return;
    }
    state.searchRecovery = { ...emptySearchRecovery(), loading: true, query: value };
    refreshMountedSearchUi();
    try {
      const params = new URLSearchParams({ q: value });
      const data = await fetchJson(getActiveUrl(), `/api/music/suggest?${params}`, { timeoutMs: 8000, signal });
      if (signal?.aborted || state.query !== value || state.mode !== "library") return;
      const tracks = buildTrackVersionGroups(data?.tracks || []).slice(0, 4).map((group) => ({
        value: group.baseTitle || group.primary?.title || "",
        title: group.baseTitle || group.primary?.title || "未知歌曲",
        meta: [group.artist || group.primary?.artist || "未知歌手", group.tracks.length > 1 ? `${formatNumber(group.tracks.length)} 个版本` : group.primary?.album || "未知专辑"].filter(Boolean).join(" · ")
      })).filter((item) => item.value);
      const artists = (data?.artists || []).slice(0, 2).map((artist) => ({
        value: artist.name || "",
        title: artist.name || "未知歌手",
        meta: `${formatNumber(artist.trackCount || 0)} 首歌曲`
      })).filter((item) => item.value);
      const albums = (data?.albums || []).filter((album) => String(album.title || "").trim() !== "_单曲").slice(0, 2).map((album) => ({
        value: album.title || "",
        title: album.title || "未知专辑",
        meta: album.artistName || "未知歌手"
      })).filter((item) => item.value);
      const playlists = searchPlaylistMatches(value).slice(0, 2).map((match) => ({
        value: match.item.name || "",
        title: match.item.name || "未命名歌单",
        meta: `${match.kind === "smart" ? "智能歌单" : "我的歌单"} · ${formatNumber(match.item.trackCount || 0)} 首`
      })).filter((item) => item.value);
      state.searchRecovery = {
        loading: false,
        query: value,
        correctedTarget: data?.correctedQuery ? searchSuggestionCorrectionTarget(data) : "",
        tracks,
        artists,
        albums,
        playlists,
        error: ""
      };
    } catch (error) {
      if (signal?.aborted || state.query !== value) return;
      state.searchRecovery = { ...emptySearchRecovery(), query: value, error: error?.message || "相近建议暂时不可用" };
    }
    refreshMountedSearchUi();
  }

  async function loadLyricSearchResults(renderGuard = null, options = {}) {
    const query = String(state.query || "").trim();
    if (state.mode !== "library" || !query) {
      state.lyricSearch = emptyLyricSearch();
      return;
    }
    const limit = Math.max(1, Math.min(100, Number(options.limit || (state.searchScope === "lyrics" ? 40 : 4))));
    const offset = Math.max(0, Number(options.offset || 0));
    const append = Boolean(options.append && offset > 0);
    const requestUrl = getActiveUrl();
    const ownController = options.signal ? null : new AbortController();
    if (ownController) {
      lyricSearchController?.abort();
      lyricSearchController = ownController;
    }
    const signal = options.signal || ownController?.signal || renderGuard?.signal;
    state.lyricSearch = append
      ? { ...state.lyricSearch, loadingMore: true, error: "" }
      : { ...emptyLyricSearch(), loading: true, limit };
    if (options.mounted && !options.request) refreshMountedSearchUi();
    const isCurrent = () => !signal?.aborted && (!renderGuard || renderGuard())
      && requestUrl === getActiveUrl() && state.query === query && state.mode === "library";
    try {
      const data = await (options.request || fetchSearchLyrics(requestUrl, query, limit, offset, signal));
      if (!isCurrent() || !currentSearchData(data)) return;
      const matches = Array.isArray(data?.matches) ? data.matches : [];
      state.lyricSearch = {
        loading: false,
        loadingMore: false,
        matches: append ? [...state.lyricSearch.matches, ...matches] : matches,
        total: Number(data?.total || 0),
        limit: Number(data?.limit || limit),
        hasMore: Boolean(data?.hasMore),
        error: ""
      };
    } catch (error) {
      if (!isCurrent()) return;
      state.lyricSearch = append
        ? { ...state.lyricSearch, loadingMore: false, error: error?.message || "歌词加载失败" }
        : { ...emptyLyricSearch(), limit, error: error?.message || "歌词搜索失败" };
    }
    if (options.mounted) refreshMountedSearchUi();
    else renderShell();
  }

  async function refreshMountedSearchResults(query, focusIntent = null) {
    controlFocus.retain(focusIntent);
    let requestCurrent = () => false;
    try {
      retireBatchList();
      cancelMusicPagination();
      const value = String(query || "").trim();
      if (normalizeSearchComparison(state.query) !== normalizeSearchComparison(value)) {
        state.searchCollapsedGroups = new Set();
        state.searchExpandedVersionGroups = new Set();
      }
      mountedSearchController?.abort();
      lyricSearchController?.abort();
      const controller = new AbortController();
      mountedSearchController = controller;
      const token = ++mountedSearchToken;
      const requestUrl = getActiveUrl();
      state.query = value;
      state.searchOpen = true;
      const generation = musicRenderGeneration;
      requestCurrent = () => moduleActive && generation === musicRenderGeneration
        && token === mountedSearchToken && mountedSearchController === controller && !controller.signal.aborted
        && requestUrl === getActiveUrl();
      controlFocus.bind(focusIntent, requestCurrent);
      state.searchOverview = state.mode === "library" && value
        ? { ...emptySearchOverview(), loading: true }
        : emptySearchOverview();
      state.searchRecovery = emptySearchRecovery();
      state.lyricSearch = state.mode === "library" && value && ["all", "lyrics"].includes(state.searchScope)
        ? { ...emptyLyricSearch(), loading: true }
        : emptyLyricSearch();
      replaceViewParams?.("music", musicRouteParams(), { replaceHistory: true });
      if (!value) {
        state.loading = false;
        state.status = "";
        if (state.mode === "library") {
          state.data = {
            ...(state.data || {}),
            query: "",
            total: Number(state.summary?.totals?.tracks || state.data?.total || 0)
          };
        }
        state.searchSuggestions = [];
        state.searchSuggestionQuery = "";
        state.searchSuggestionIndex = -1;
        state.searchSuggestionLoading = false;
        state.lyricSearch = emptyLyricSearch();
        state.searchRecovery = emptySearchRecovery();
        refreshMountedSearchUi();
        return;
      }

      if (state.mode === "library" && state.searchScope === "lyrics") {
        state.loading = false;
        state.status = "";
        state.searchOverview = emptySearchOverview();
        state.data = { ...(state.data || {}), query: value, tracks: [], rawTracks: [], rawLoaded: 0, total: 0, hasMore: false };
        refreshMountedSearchUi();
        await loadLyricSearchResults(null, { signal: controller.signal, mounted: true, limit: 40 });
        if (!state.lyricSearch.matches.length) await loadSearchRecovery(value, controller.signal);
        return;
      }

      if (state.mode === "library" && state.searchScope === "playlists") {
        state.loading = false;
        state.status = "";
        state.searchOverview = emptySearchOverview();
        state.lyricSearch = emptyLyricSearch();
        state.data = { ...(state.data || {}), query: value, tracks: [], rawTracks: [], rawLoaded: 0, total: 0, hasMore: false };
        refreshMountedSearchUi();
        if (!searchPlaylistMatches(value).length) await loadSearchRecovery(value, controller.signal);
        return;
      }

      state.loading = true;
      state.status = "正在搜索本地音乐";
      clearPendingSearchData(value);
      refreshMountedSearchUi();
      let sections;
      try {
        const tracks = fetchJson(requestUrl, musicListPath(), { timeoutMs: 18000, signal: controller.signal });
        sections = startComprehensiveSearch(requestUrl, controller.signal);
        const data = await tracks;
        const account = accountPayloadOwner(data) || captureAccountOwner(requestUrl);
        const isCurrent = () => requestCurrent() && state.query === value && isAccountOwnerCurrent(account);
        if (!isCurrent()) return;
        applyLoadedMusicData(data);
        if (!state.data?.tracks?.length) state.searchRecovery = { ...emptySearchRecovery(), loading: true, query: value };
        els.viewTitle.textContent = musicTitle();
        els.viewMeta.textContent = musicMeta(data);
        refreshMountedSearchUi();
        if (state.mode === "library") {
          await Promise.all([
            loadSearchOverview(isCurrent, { signal: controller.signal, mounted: true, request: sections?.overview }),
            ["all", "lyrics"].includes(state.searchScope)
              ? loadLyricSearchResults(isCurrent, {
                signal: controller.signal,
                mounted: true,
                request: state.searchScope === "all" ? sections?.lyrics : null,
                limit: state.searchScope === "lyrics" ? 40 : 4
              })
              : Promise.resolve(),
            !state.data?.tracks?.length ? loadSearchRecovery(value, controller.signal) : Promise.resolve()
          ]);
        }
      } catch (error) {
        if (!requestCurrent() || state.query !== value) return;
        state.loading = false;
        state.status = error?.message || "音乐搜索失败";
        refreshMountedSearchUi();
      } finally {
        sections?.release();
      }
    } catch (error) {
      controlFocus.cancel(focusIntent);
      throw error;
    } finally {
      if (requestCurrent()) controlFocus.finish(focusIntent);
      else controlFocus.cancel(focusIntent);
    }
  }

  function clearPendingSearchData(query) {
    const common = { ...(state.data || {}), query, total: 0, hasMore: false };
    if (state.mode === "artists") {
      state.data = { ...common, artists: [] };
      return;
    }
    if (state.mode === "albums") {
      state.data = { ...common, albums: [] };
      return;
    }
    state.data = { ...common, tracks: [], rawTracks: [], rawLoaded: 0 };
  }

  async function openTrack(trackId, options = {}) {
    const id = String(trackId || "").trim();
    if (!id || (options.renderGuard && !options.renderGuard())) return;
    const generation = ++openTrackGeneration;
    const originalQueue = state.queue;
    const queue = options.queue?.length ? options.queue : null;
    const queueOwner = queue && ((options.fromList && batchListOwner) || localQueueOwner());
    const selection = !queue && options.fromList && batchListOwner?.deferredPreview ? batchListOwner : null;
    pendingTrackSelection = generation;
    retireTrackAudioPreparation();
    const activeUrl = getActiveUrl();
    let playbackSession = playReportSession;
    let accountScope = null;
    let preparation = null;
    const isCurrent = () => generation === openTrackGeneration && getActiveUrl() === activeUrl
      && playReportSession === playbackSession && (!options.renderGuard || options.renderGuard())
      && !preparation?.retired && (!accountScope || isAccountOwnerCurrent(accountScope));
    ensureAudio();
    state.loading = true;
    state.status = "正在打开歌曲";
    renderShell();
    const query = musicListQuery();
    try {
      // A playback selection can reuse the currently owned queue URL.
      // Detail still supplies the final stream URL, resume point and play session.
      const candidate = options.autoplay !== false && !options.renderGuard && gaplessPreloadTrackId !== id
        ? (queue || state.queue).find(track => track.id === id) : null;
      const owner = trackPreferences.ownerOf(candidate);
      if (id !== "." && id !== ".." && candidate?.streamUrl === `/media/music/${encodeURIComponent(id)}` && owner?.sourceUrl === activeUrl
        && owner.accountScope.owner !== "pending" && isAccountOwnerCurrent(owner.accountScope)) {
        accountScope = owner.accountScope;
      }
      const controller = accountScope ? new AbortController() : null;
      // A write acknowledged while this GET is in flight cannot freshen its snapshot.
      const resumeRead = resumePositions.atRead(activeUrl, id, accountScope || captureAccountOwner(activeUrl));
      const detail = fetchJson(activeUrl, `/api/music/tracks/${encodeURIComponent(id)}${query ? `?${query}` : ""}`, {
        timeoutMs: 18000,
        signal: controller?.signal || options.renderGuard?.signal
      });
      if (controller) {
        const authorized = prepareAccountOwner(activeUrl, { signal: controller.signal }).then(() => isCurrent());
        const source = audioSourceStore.prepare(absoluteUrl(activeUrl, candidate.streamUrl), controller.signal, authorized);
        preparation = trackAudioPreparation = { controller, source, accountScope };
      }
      const data = await detail;
      if (!isCurrent()) return;
      accountScope = accountPayloadOwner(data) || accountScope;
      if (!isCurrent()) return;
      const track = requireTrackDetail(data, id, activeUrl);
      saveProgress();
      cancelCrossfade();
      gaplessHandoffPending = false;
      const hasRequestedSeek = Object.prototype.hasOwnProperty.call(options, "seekMs");
      const requestedSeek = Number(options.seekMs);
      const requestedSeekMs = Number.isFinite(requestedSeek) ? Math.max(0, requestedSeek) : 0;
      const resumeMs = hasRequestedSeek ? requestedSeekMs
        : resumePositions.positionFor(resumeRead, activeUrl, id, accountScope || captureAccountOwner(activeUrl));
      state.current = resumeMs === null ? track : trackPreferences.clone(track, { positionMs: resumeMs });
      state.lyrics = data.lyrics || { lines: [], raw: "" };
      state.prevId = data.prevId || "";
      state.nextId = data.nextId || "";
      state.loading = false;
      state.status = "";
      playReportSession += 1;
      playbackSession = playReportSession;
      currentPlaybackUrl = activeUrl;
      cancelProgressClock();
      progressSession = createMusicProgressSession(state.current.id, activeUrl, data.serverClockMs);
      progressClaimRequired = false;
      playedReport = null;
      state.playReportedTrackId = "";
      state.lyricFollowPaused = false;
      currentLyricIndex = -1;
      // The requested order may supply a preload hint, but does not replace
      // the playing or saved queue before the detail succeeds. A later edit wins.
      if (queueOwner && state.queue === originalQueue && isAccountOwnerCurrent(queueOwner.account)) {
        queueEditOwner = null;
        replaceListQueue(queue, queueOwner);
      } else if (selection && state.queue === originalQueue && ownsBatchList(selection)
          && state.data?.tracks?.some(track => track.id === id) && !ownsQueueEdit() && !ownsBatchPlaybackQueue()) {
        previewQueue = state.data.tracks;
        replaceListQueue(previewQueue);
      }
      mergeTrackIntoQueue(state.current);
      rememberLastTrack(state.current);
      if (state.fullscreen && !hasLyrics()) state.fullPanel = "cover";
      if (options.openLyrics && hasLyrics()) {
        state.fullscreen = true;
        state.fullPanel = "lyrics";
      }
      const prepared = preparation?.source;
      if (prepared && prepared.url !== absoluteUrl(activeUrl, state.current?.streamUrl)) preparation.controller.abort();
      const loaded = await loadAudioTrack(state.current, options.autoplay !== false, isCurrent, activeUrl, prepared,
        resumeMs === null ? null : resumeMs / 1000, accountScope);
      if (!loaded || !isCurrent() || state.current?.id !== id) return;
      state.loading = false;
      scheduleGaplessPreload();
      renderShell();
      if (options.openLyrics && hasLyrics()) window.requestAnimationFrame(() => updateLyricHighlight(true));
    } catch (error) {
      if (!isCurrent()) return;
      state.loading = false;
      state.status = error?.message || "歌曲打开失败";
      renderShell();
    } finally {
      preparation?.controller.abort();
      if (trackAudioPreparation === preparation) trackAudioPreparation = null;
      if (pendingTrackSelection === generation) pendingTrackSelection = 0;
    }
  }

  function retireTrackAudioPreparation() {
    if (!trackAudioPreparation) return;
    trackAudioPreparation.retired = true;
    trackAudioPreparation.controller.abort();
    trackAudioPreparation = null;
  }

  function requireTrackDetail(data, id, activeUrl) {
    const track = data?.track;
    if (track?.id === id && typeof track.streamUrl === "string" && track.streamUrl.trim()) {
      try {
        const { pathname } = new URL(track.streamUrl, activeUrl);
        // Only the library's own stream route embeds the song ID.
        const prefix = "/media/music/";
        if (!pathname.startsWith(prefix) || decodeURIComponent(pathname.slice(prefix.length)) === id) return track;
      } catch {}
    }
    throw new Error("歌曲资料不完整或与所选歌曲不符，请重试");
  }

  function mergeTrackIntoQueue(track) {
    if (!track?.id) return;
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const index = queue.findIndex((item) => item.id === track.id);
    if (index >= 0) {
      state.queue = queue.map((item) => (item.id === track.id
        ? trackPreferences.inherit({ ...item, ...track }, track) : item));
      if (queue === previewQueue) previewQueue = state.queue;
      return;
    }
    markMixedQueue(track.id);
    state.queue = [track, ...queue];
  }

  function markMixedQueue(trackId = "") {
    const source = playbackQueueOwner;
    if (!source?.playlist || source.mixedLists) return;
    // A direct link can open even after the list request failed. The previous
    // page's tracks cannot prove membership in a retired or missing list.
    if (source.key !== batchListOwner?.key || source.key !== batchListKey()
      || (trackId && !state.data?.tracks?.some(track => track.id === trackId))) {
      playbackQueueOwner = { ...source, mixedLists: true };
    }
  }

  async function loadAudioTrack(track, autoplay, guard = () => true, activeUrl = getActiveUrl(), prepared = null, start = null, accountScope = null) {
    if (!track?.streamUrl || !guard()) return false;
    ensureAudio();
    const target = absoluteUrl(activeUrl, track.streamUrl);
    const targetAudio = audio;
    const playback = createAudioPlayback(targetAudio, track.id, activeUrl, accountScope || captureAccountOwner(activeUrl));
    playback.pendingSeek = start;
    audioPlayback = playback;
    const loaded = await audioSourceStore.load("current", targetAudio, target, {
      clearBefore: true,
      prepared,
      guard: () => currentAudioPlayback(targetAudio) === playback && guard(),
      onAttach: source => { playback.source = source; }
    });
    if (!loaded || !guard() || attachedAudioPlayback(targetAudio) !== playback) return false;
    if (!playback.metadataReady && playback.pendingSeek !== null) targetAudio.currentTime = playback.pendingSeek;
    targetAudio.playbackRate = state.playbackSpeed;
    if (autoplay) playAudio();
    return true;
  }

  function createAudioPlayback(target, trackId, activeUrl, accountScope) {
    return { target, trackId, activeUrl, accountScope, session: playReportSession, source: "", metadataReady: false, pendingSeek: null };
  }

  function currentAudioPlayback(target = audio) {
    const playback = audioPlayback;
    return playback && target === audio && target === playback.target && playback.trackId === state.current?.id
      && playback.activeUrl === currentPlaybackUrl && playback.session === playReportSession
      && isAccountOwnerCurrent(playback.accountScope) ? playback : null;
  }

  function attachedAudioPlayback(target = audio) {
    const playback = currentAudioPlayback(target);
    return playback?.source && target.src === playback.source ? playback : null;
  }

  function seekCurrentAudio(seconds) {
    const playback = currentAudioPlayback();
    if (!playback || !Number.isFinite(seconds)) return false;
    if (!playback.metadataReady) playback.pendingSeek = seconds;
    if (attachedAudioPlayback() === playback) audio.currentTime = seconds;
    return true;
  }

  function ensureAudio() {
    if (!audio) {
      audio = new Audio();
      audio.preload = "metadata";
      audio.volume = state.volume;
      audio.playbackRate = state.playbackSpeed;
    }
    installAudioEvents(audio);
    installMediaSessionHandlers();
  }

  function installAudioEvents(target) {
    if (!target || audioEventTargets.has(target)) return;
    audioEventTargets.add(target);
    target.addEventListener("play", () => {
      if (!attachedAudioPlayback(target) || target.paused) return;
      state.playing = true;
      reportPlayedOnce();
      updatePlaybackUi();
    });
    target.addEventListener("pause", () => {
      if (!attachedAudioPlayback(target) || !target.paused) return;
      state.playing = false;
      saveProgressSoon();
      updatePlaybackUi();
    });
    target.addEventListener("loadedmetadata", () => {
      const playback = attachedAudioPlayback(target);
      if (!playback || playback.metadataReady || target.readyState < 1 || (target.currentSrc && target.currentSrc !== playback.source)) return;
      const pendingSeek = playback.pendingSeek;
      const saved = Number(state.current?.positionMs || 0) / 1000;
      playback.metadataReady = true;
      playback.pendingSeek = null;
      if (pendingSeek !== null) target.currentTime = Number.isFinite(target.duration) ? Math.min(pendingSeek, target.duration) : pendingSeek;
      else if (saved > 0 && Number.isFinite(target.duration) && saved < target.duration - 3) target.currentTime = saved;
      if (!target.paused) reportPlayedOnce({ claim: false });
      updatePlaybackUi();
    });
    target.addEventListener("timeupdate", () => {
      const playback = attachedAudioPlayback(target);
      if (!playback) return;
      updatePlaybackUi();
      if (state.fullscreen) updateLyricHighlight();
      saveProgressSoon();
      if (playback.metadataReady) maybePromoteGaplessPreload(target);
    });
    target.addEventListener("ended", () => {
      if (!attachedAudioPlayback(target)?.metadataReady || target.ended === false) return;
      saveProgressSoon(0);
      if (sleepAfterCurrentTimerActive()) {
        expireSleepTimer();
        return;
      }
      if (pendingTrackSelection) return;
      if (state.repeat === "one") {
        target.currentTime = 0;
        playAudio();
        return;
      }
      if (tryPromoteGaplessPreload({ force: true })) return;
      playAdjacent(1, { wrap: state.repeat === "all" }).catch(() => {});
    });
    target.addEventListener("error", () => {
      if (!attachedAudioPlayback(target)) return;
      state.status = "音频播放失败";
      state.playing = false;
      renderMusicUiPreservingSearch();
    });
  }

  function renderShell() {
    if (!moduleActive || !els.viewContent) return;
    playlistReceipts.cancel({ retainNotice: true });
    closeQueuePosition(false);
    reconcileTrackPreferences();
    const focusedCollectionInput = els.viewContent.querySelector(".music-mobile-collection-search input");
    const collectionFocus = focusedCollectionInput?.dataset.query === state.collectionQuery
      && document.activeElement === focusedCollectionInput
      ? { scope: focusedCollectionInput.dataset.scope, value: focusedCollectionInput.value,
          start: focusedCollectionInput.selectionStart, end: focusedCollectionInput.selectionEnd,
          direction: focusedCollectionInput.selectionDirection } : null;
    const capturedSearchFocus = controlFocus.current() ? null : captureMusicSearchFocus();
    if (capturedSearchFocus) pendingSearchFocus = capturedSearchFocus;
    const searchFocus = pendingSearchFocus;
    const batchFocus = batchQueue.captureFocus(els.viewContent);
    const browsedLyrics = state.lyricFollowPaused ? mountedFullPlayer?.lyricPage : null;
    const lyricScroll = browsedLyrics && {
      source: browsedLyrics.source, start: browsedLyrics.start, top: browsedLyrics.lines.scrollTop
    };
    playbackSettingsSession = null;
    progressBindings = [];
    currentLyricIndex = -1;
    cancelLyricHighlight();
    mountedQueueList = null;
    mountedMusicShell = mountedFullPlayer = null;
    els.viewContent.innerHTML = "";
    const shell = document.createElement("section");
    const searchFocused = Boolean(state.searchOpen || state.query);
    shell.className = `music-mobile-shell${searchFocused ? " is-search-focused" : ""}`;
    if (!searchFocused && !state.fullscreen && !state.playlistActionTrackId) shell.append(renderPlaylistReceiptPanel());
    if (searchFocused) {
      shell.append(renderSearchSurface(), renderSearchContentRegion());
    } else {
      const home = isHomeView();
      const detail = collectionView.isCollectionDetailView();
      const collectionBrowser = collectionView.isCollectionBrowserView();
      const playlistDetail = isPlaylistDetailView();
      const autoCollectionDetail = isAutoCollectionView();
      const focusedLibrary = focusedLibraryView.isFocusedLibraryView();
      if (detail) {
        shell.append(collectionView.renderDetailHero(), collectionView.renderDetailListHeader(), renderTrackList());
      } else if (collectionBrowser) {
        shell.append(
          collectionView.renderBrowserHeader(openMusicSearch),
          collectionView.renderBrowserToolbar(),
          collectionView.renderBrowserContent()
        );
      } else if (playlistDetail || autoCollectionDetail) {
        if (playlistDetail) shell.append(renderPlaylistHero(), renderPlaylistListHeader());
        else shell.append(renderAutoCollectionHero(), renderAutoCollectionListHeader());
        const search = collectionSearchSnapshot();
        shell.append(renderCollectionSearch(search), renderCollectionSearchResults(search));
      } else if (focusedLibrary) {
        const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
        shell.append(focusedLibraryView.renderHeader(openMusicSearch), focusedLibraryView.renderToolbar());
        if (state.loading || tracks.length) shell.append(renderTrackList());
        else shell.append(focusedLibraryView.renderEmpty());
      } else {
        shell.append(renderSearchLauncher(openMusicSearch), renderLibraryHeader());
        if (home) {
          shell.append(
            renderQuickAccess(),
            renderRecentListening(),
            renderPlaylists(),
            renderSmartPlaylists()
          );
        } else {
          shell.append(renderTabs(), renderControls());
          shell.append(renderTrackList());
        }
      }
    }
    if (!searchFocused) shell.append(renderMiniPlayer());
    if (!searchFocused && state.libraryFiltersOpen) shell.append(renderFacetFilters());
    if (!searchFocused && state.sortSheetOpen) shell.append(renderLibrarySortBackdrop(), renderLibrarySortSheet());
    if (!searchFocused && state.historyActionsOpen) shell.append(renderHistoryActionsBackdrop(), renderHistoryActionsSheet());
    if (state.fullscreen) shell.append(renderFullPlayer());
    if (state.settingsOpen) shell.append(renderSettingsBackdrop(), renderSettingsSheet());
    if (state.trackActionId) shell.append(renderTrackActionsBackdrop(), renderTrackActionsSheet());
    if (state.playlistActionTrackId) shell.append(renderPlaylistActionsBackdrop(), renderPlaylistActionsSheet());
    els.viewContent.append(shell);
    const owner = { shell, miniPlayer: shell.querySelector(".music-mobile-mini-player"), playbackToggle: shell.querySelector("[data-music-playback-toggle]"),
      generation: musicRenderGeneration, sourceUrl: getActiveUrl(),
      account: captureAccountOwner(getActiveUrl()), route: JSON.stringify(musicRouteParams()), guard: musicRenderGuard };
    mountedMusicShell = owner;
    guardMusicSurface(shell, () => ownsMusicShell(owner));
    const full = shell.querySelector(".music-mobile-full-player");
    if (full) bindMountedFullPlayer(full, owner, lyricScroll);
    document.body.classList.toggle("music-player-open", state.fullscreen);
    document.body.classList.toggle("music-search-open", searchFocused);
    document.body.classList.toggle("music-library-filter-open", state.libraryFiltersOpen);
    document.body.classList.toggle("music-library-sort-open", state.sortSheetOpen);
    els.viewTitle.textContent = musicTitle();
    els.viewMeta.textContent = state.status || musicMeta(state.data);
    updatePlaybackUi();
    restoreMusicSearchFocus(searchFocus);
    if (collectionFocus?.scope === collectionScope()) {
      const input = shell.querySelector(".music-mobile-collection-search input");
      if (input && !input.disabled) {
        input.value = collectionFocus.value;
        input.focus({ preventScroll: true });
        input.setSelectionRange?.(collectionFocus.start, collectionFocus.end, collectionFocus.direction || "none");
      }
    }
    batchQueue.restoreFocus(els.viewContent, batchFocus);
    if (queueSearch?.isCurrent()) queueSearch.refresh();
    else closeQueueSearch(false);
    if (state.fullscreen) updateLyricHighlight(true);
    if (state.pendingCurrentReveal && !state.loading && !state.fullscreen) {
      schedulePendingCurrentReveal();
    }
  }

  function ownsMusicShell(owner) {
    return Boolean(owner && owner === mountedMusicShell && moduleActive
      && owner.generation === musicRenderGeneration
      && owner.shell.isConnected && owner.shell.parentElement === els.viewContent
      && els.viewContent.querySelector(".music-mobile-shell") === owner.shell);
  }

  function renderPlaylistReceiptPanel() {
    const panel = document.createElement("div");
    panel.className = "music-mobile-playlist-receipts";
    const check = document.createElement("button");
    check.type = "button";
    check.className = "music-mobile-text-button";
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    status.tabIndex = -1;
    panel.append(check, status);
    check.addEventListener("click", () => {
      const owner = mountedMusicShell;
      const mutation = playlistMutationGeneration;
      void playlistReceipts.recover(() => ownsMusicShell(owner)
        && owner.sourceUrl === getActiveUrl() && isAccountOwnerCurrent(owner.account)
        && mutation === playlistMutationGeneration && owner.route === JSON.stringify(musicRouteParams())
        && (!owner.guard || owner.guard()) && !owner.guard?.signal?.aborted && panel.isConnected);
    });
    setPlaylistReceiptPanelState(panel, playlistReceipts.recoveryState());
    return panel;
  }

  function setPlaylistReceiptPanelState(panel, { count, reading, text }) {
    const [check, status] = panel.children;
    const hadFocus = document.activeElement === check;
    panel.hidden = !count && !text;
    check.hidden = !count;
    check.setAttribute("aria-disabled", String(reading));
    check.textContent = reading ? "正在核对歌单创建回执" : "核对歌单创建回执";
    status.textContent = text || (count ? `${formatNumber(count)} 份创建结果待核对` : "");
    if (hadFocus && !count && text) status.focus({ preventScroll: true });
  }

  function refreshPlaylistReceiptUi() {
    const owner = mountedMusicShell;
    if (!ownsMusicShell(owner)) return;
    const receiptState = playlistReceipts.recoveryState();
    for (const panel of owner.shell.querySelectorAll(".music-mobile-playlist-receipts")) {
      setPlaylistReceiptPanelState(panel, receiptState);
    }
  }

  function guardMusicSurface(node, current) {
    const guard = (event) => {
      if (current()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ["click", "change", "input", "keydown", "wheel", "touchstart", "touchmove", "touchend", "pointerdown", "pointermove", "pointerup"]) {
      node.addEventListener(type, guard, { capture: true });
    }
  }

  function bindMountedFullPlayer(full, owner, lyricScroll = null) {
    const lyricPage = lyricPagesByContainer.get(full.querySelector(".music-mobile-full-lyric-lines"));
    const mounted = { full, owner, lyricPage };
    mountedFullPlayer = mounted;
    if (lyricPage) {
      if (lyricScroll?.source === lyricPage.source) {
        renderLyricPage(lyricPage, lyricScroll.start);
        lyricPage.lines.scrollTop = lyricScroll.top;
      } else {
        renderLyricPage(lyricPage, lyricIndexAt(lyricPage.source, lyricPlaybackTime()));
      }
    }
    guardMusicSurface(full, () => mountedFullPlayer === mounted && ownsMusicShell(owner)
      && state.fullscreen && full.isConnected && full.parentElement === owner.shell);
  }

  function reuseMountedMusicBackground() {
    const owner = mountedMusicShell;
    if (!ownsMusicShell(owner) || (owner.guard && !owner.guard()) || owner.guard?.signal?.aborted
      || owner.sourceUrl !== getActiveUrl() || !isAccountOwnerCurrent(owner.account)
      || owner.route !== JSON.stringify(musicRouteParams())
      || state.searchOpen || state.query || state.libraryFiltersOpen || state.sortSheetOpen
      || state.historyActionsOpen || state.settingsOpen || state.trackActionId || state.playlistActionTrackId) return false;
    const mounted = mountedFullPlayer;
    if (state.fullscreen ? Boolean(mounted || owner.shell.querySelector(".music-mobile-full-player"))
      : !mounted || mounted.owner !== owner || !mounted.full.isConnected || mounted.full.parentElement !== owner.shell) return false;
    playbackSettingsSession = null;
    currentLyricIndex = -1;
    cancelLyricHighlight();
    mountedQueueList = null;
    if (state.fullscreen) {
      const full = renderFullPlayer();
      owner.shell.append(full);
      bindMountedFullPlayer(full, owner);
    } else {
      mounted.full.remove();
      mountedFullPlayer = null;
      progressBindings = progressBindings.filter(binding => Object.values(binding).some(node => node?.isConnected));
    }
    document.body.classList.toggle("music-player-open", state.fullscreen);
    els.viewTitle.textContent = musicTitle();
    els.viewMeta.textContent = state.status || musicMeta(state.data);
    updatePlaybackUi();
    if (state.fullscreen) updateLyricHighlight(true);
    return true;
  }

  function renderSearchSurface() {
    const surface = document.createElement("section");
    surface.className = "music-mobile-search-surface";
    const bar = document.createElement("div");
    bar.className = "music-mobile-search-bar";
    const back = symbolButton("arrow-back", closeSearch, false, "music-mobile-search-back", "返回");

    const search = document.createElement("input");
    search.type = "search";
    search.className = "music-mobile-search-input";
    search.setAttribute("aria-label", "搜索音乐");
    search.setAttribute("enterkeyhint", "search");
    search.setAttribute("role", "combobox");
    search.setAttribute("aria-autocomplete", "list");
    search.setAttribute("aria-controls", "musicSearchSuggestions");
    search.setAttribute("aria-expanded", state.searchSuggestions.length || state.searchSuggestionLoading ? "true" : "false");
    search.autocomplete = "off";
    search.placeholder = searchScopePlaceholder(state.searchScope);
    search.value = state.query;
    let composing = false;
    const isComposing = (event) => composing || event?.isComposing || event?.keyCode === 229;
    const isCurrentInput = () => moduleActive && search.isConnected
      && els.viewContent.querySelector(".music-mobile-search-input") === search;
    search.addEventListener("compositionstart", () => {
      if (!isCurrentInput()) return;
      composing = true;
      pauseSearchForComposition();
    });
    search.addEventListener("compositionend", () => {
      composing = false;
      if (isCurrentInput()) scheduleLiveSearch(search.value);
    });
    search.addEventListener("pointerdown", (event) => {
      if (!search.value) return;
      const bounds = search.getBoundingClientRect();
      if (event.clientX < bounds.right - 56) return;
      event.preventDefault();
      event.stopPropagation();
      search.value = "";
      scheduleLiveSearch("");
      search.focus({ preventScroll: true });
    });
    search.addEventListener("input", (event) => {
      if (!isCurrentInput()) return;
      if (isComposing(event)) {
        pauseSearchForComposition();
        return;
      }
      scheduleLiveSearch(search.value);
    });
    search.addEventListener("search", (event) => {
      if (!isCurrentInput() || isComposing(event)) return;
      state.searchSuggestions = [];
      state.searchSuggestionIndex = -1;
      state.searchSuggestionLoading = false;
      commitMusicSearch(search.value, { remember: true });
    });
    search.addEventListener("keydown", (event) => {
      if (isCurrentInput() && !isComposing(event)) handleSearchSuggestionKeydown(event, search);
    });

    bar.append(back, search);
    surface.append(bar, renderSearchSuggestionsRegion(), renderSearchSummaryRegion());
    return surface;
  }

  function openMusicSearch() {
    if (!state.searchOpen) {
      state.searchReturn = {
        mode: state.mode,
        dashboard: state.dashboard,
        favorite: state.favorite,
        artistId: state.artistId,
        albumId: state.albumId,
        genre: state.genre,
        language: state.language
      };
    }
    state.searchOpen = true;
    renderShell();
    window.requestAnimationFrame(() => els.viewContent.querySelector(".music-mobile-search-input")?.focus());
  }

  function renderSearchSummaryRegion() {
    const region = document.createElement("div");
    region.className = "music-mobile-search-summary-region";
    if (!state.query) return region;
    const resultsHead = document.createElement("div");
    resultsHead.className = "music-mobile-search-results-head";
    const text = document.createElement("span");
    const meta = document.createElement("small");
    meta.textContent = state.searchScope === "lyrics"
      ? (state.lyricSearch.loading ? "正在搜索歌词" : `${formatNumber(state.lyricSearch.total || 0)} 首歌词命中`)
      : state.searchScope === "playlists"
        ? `${formatNumber(searchPlaylistMatches(state.query).length)} 个歌单命中`
        : state.loading ? "正在搜索本地音乐" : musicMeta(state.data);
    text.append(meta);
    const actions = document.createElement("div");
    actions.className = "music-mobile-search-results-actions";
    if (state.mode === "library" && ["all", "songs"].includes(state.searchScope)) actions.append(renderSearchFilterMenu());
    if (!["lyrics", "playlists"].includes(state.searchScope)) actions.append(renderMusicSort());
    resultsHead.append(text, actions);
    region.append(renderSearchScopes());
    if (state.mode === "library" && state.searchScope === "all" && hasActiveSearchFilters()) {
      region.append(renderSearchFilterNotice());
    }
    if (state.searchScope !== "all") {
      region.append(resultsHead);
      const hintText = shouldShowSearchSortHint() ? searchSortHint() : "";
      if (hintText) {
        const hint = document.createElement("p");
        hint.className = "music-mobile-search-sort-hint";
        hint.textContent = hintText;
        region.append(hint);
      }
    }
    return region;
  }

  function searchFilterItems() {
    return [
      { key: "all", label: "全部", active: !hasActiveSearchFilters() },
      { key: "favorite", label: "已收藏", active: state.searchFavorite },
      { key: "lyrics", label: "有歌词", active: state.searchLyrics },
      { key: "rating", label: "4 分以上", active: state.searchMinRating >= 4 },
      { key: "quality", label: "无损", active: state.searchQuality === "lossless" }
    ];
  }

  function renderSearchQuickFilters() {
    const filters = document.createElement("div");
    filters.className = "music-mobile-search-quick-filters";
    for (const item of searchFilterItems()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = item.active ? "active" : "";
      button.textContent = item.label;
      button.setAttribute("aria-pressed", item.active ? "true" : "false");
      button.addEventListener("click", () => toggleSearchFilter(item.key, button));
      filters.append(button);
    }
    return filters;
  }

  function renderSearchFilterNotice() {
    const notice = document.createElement("div");
    notice.className = "music-mobile-search-filter-notice";
    const text = document.createElement("span");
    const labels = searchFilterItems().filter(item => item.key !== "all" && item.active).map(item => item.label);
    text.textContent = `歌曲筛选：${labels.join(" · ")}`;
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "清除";
    clear.setAttribute("aria-label", "清除歌曲筛选");
    clear.addEventListener("click", () => toggleSearchFilter("all", clear));
    notice.append(text, clear);
    return notice;
  }

  function renderSearchFilterMenu() {
    const details = document.createElement("details");
    details.className = "music-mobile-search-filter-menu";
    const summary = document.createElement("summary");
    const activeCount = searchFilterItems().filter(item => item.key !== "all" && item.active).length;
    summary.textContent = activeCount ? `筛选 ${activeCount}` : "筛选";
    details.append(summary, renderSearchQuickFilters());
    return details;
  }

  function toggleSearchFilter(key, origin) {
    const targetKind = state.mode === "library" && state.searchScope === "songs"
      ? "search-filter" : "search-input";
    const focusIntent = beginMusicControlFocus(targetKind, origin);
    if (key === "all") resetSearchFilters();
    else if (key === "favorite") state.searchFavorite = !state.searchFavorite;
    else if (key === "lyrics") state.searchLyrics = !state.searchLyrics;
    else if (key === "rating") state.searchMinRating = state.searchMinRating >= 4 ? 0 : 4;
    else if (key === "quality") state.searchQuality = state.searchQuality === "lossless" ? "" : "lossless";
    refreshMountedSearchResults(state.query, focusIntent).catch(() => controlFocus.cancel(focusIntent));
  }

  function hasActiveSearchFilters() {
    return Boolean(state.searchFavorite || state.searchLyrics || state.searchMinRating || state.searchQuality);
  }

  function resetSearchFilters() {
    state.searchFavorite = false;
    state.searchLyrics = false;
    state.searchMinRating = 0;
    state.searchQuality = "";
  }

  function renderSearchContentRegion() {
    const region = document.createElement("div");
    region.className = "music-mobile-search-content-region";
    region.append(renderSearchContent());
    return region;
  }

  function renderSearchContent() {
    if (!state.query) return renderSearchDiscovery();
    if (state.mode === "artists" || state.mode === "albums") {
      return collectionView.renderBrowserContent({ showLanguages: false });
    }
    if (state.searchScope === "songs") return shouldRenderSearchRecovery() ? renderSearchRecovery() : renderSearchSongResults();
    if (state.searchScope === "lyrics") return shouldRenderSearchRecovery() ? renderSearchRecovery() : renderLyricSearchResults();
    if (state.searchScope === "playlists") return shouldRenderSearchRecovery() ? renderSearchRecovery() : renderPlaylistSearchResults();
    const fragment = document.createDocumentFragment();
    if (shouldRenderSearchRecovery()) fragment.append(renderSearchRecovery());
    fragment.append(renderSearchOverview());
    if (state.lyricSearch.loading || state.lyricSearch.matches.length || state.lyricSearch.error) {
      fragment.append(renderLyricSearchResults({ preview: true, collapsible: false }));
    }
    fragment.append(renderSearchSongResults({ preview: true, collapsible: false }));
    return fragment;
  }

  function shouldRenderSearchRecovery() {
    if (!state.query || state.mode !== "library") return false;
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    if (state.searchScope === "songs") return !state.loading && !tracks.length;
    if (state.searchScope === "lyrics") return !state.lyricSearch.loading && !state.lyricSearch.matches.length;
    if (state.searchScope === "playlists") return !searchPlaylistMatches(state.query).length;
    if (state.loading) return false;
    if (hasActiveSearchFilters() && !tracks.length) return true;
    if (state.searchOverview.loading || state.lyricSearch.loading) return false;
    return !tracks.length
      && !state.searchOverview.artists.length
      && !state.searchOverview.albums.length
      && !searchPlaylistMatches(state.query).length
      && !state.lyricSearch.matches.length;
  }

  function renderSearchRecovery() {
    const recovery = state.searchRecovery || emptySearchRecovery();
    const panel = document.createElement("section");
    panel.className = "music-mobile-search-recovery";
    const eyebrow = document.createElement("small");
    eyebrow.textContent = hasActiveSearchFilters() ? "筛选诊断" : state.searchScope !== "all" ? "范围诊断" : "搜索建议";
    const title = document.createElement("strong");
    title.textContent = hasActiveSearchFilters()
      ? "当前筛选把结果挡住了"
      : state.searchScope !== "all"
        ? `“${searchScopeLabel(state.searchScope)}”中没有结果`
        : "没有找到直接匹配";
    const meta = document.createElement("p");
    const suggestionCount = searchRecoverySuggestionCount(recovery);
    meta.textContent = recovery.loading
      ? "正在检查未筛选结果和相近关键词…"
      : hasActiveSearchFilters()
        ? suggestionCount ? `不带当前筛选时找到了 ${formatNumber(suggestionCount)} 条可继续查看的候选。` : "可以先恢复全部结果，再逐个缩小范围。"
        : suggestionCount ? `为“${state.query}”找到了 ${formatNumber(suggestionCount)} 条相近建议。` : "可以调整关键词，或返回综合结果继续查找。";
    panel.append(eyebrow, title, meta);

    const actions = document.createElement("div");
    actions.className = "music-mobile-search-recovery-actions";
    if (hasActiveSearchFilters()) {
      actions.append(searchRecoveryAction("清除筛选", () => {
        resetSearchFilters();
        refreshMountedSearchResults(state.query).catch(() => {});
      }, true));
    }
    if (state.searchScope !== "all") actions.append(searchRecoveryAction("查看综合", () => switchSearchScope("all"), !hasActiveSearchFilters()));
    if (recovery.correctedTarget && normalizeSearchComparison(recovery.correctedTarget) !== normalizeSearchComparison(state.query)) {
      actions.append(searchRecoveryAction(`搜索“${recovery.correctedTarget}”`, () => commitMusicSearch(recovery.correctedTarget, { remember: true }), !actions.childElementCount));
    }
    if (!actions.childElementCount && !suggestionCount && !recovery.loading) {
      actions.append(searchRecoveryAction("修改关键词", focusSearchInputForRetry, true));
    }
    if (actions.childElementCount) panel.append(actions);
    if (suggestionCount) panel.append(renderSearchRecoverySuggestions(recovery));
    if (recovery.error) {
      const error = document.createElement("small");
      error.className = "music-mobile-search-recovery-error";
      error.textContent = recovery.error;
      panel.append(error);
    }
    return panel;
  }

  function searchScopeLabel(scope) {
    return { songs: "歌曲", lyrics: "歌词", artists: "歌手", albums: "专辑", playlists: "歌单" }[scope] || "综合";
  }

  function searchRecoverySuggestionCount(recovery) {
    const seen = new Set();
    for (const item of [...recovery.tracks, ...recovery.artists, ...recovery.albums, ...recovery.playlists]) {
      const key = normalizeSearchComparison(item.value);
      if (key) seen.add(key);
    }
    return seen.size;
  }

  function searchRecoveryAction(label, action, primary = false) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `music-mobile-search-recovery-action${primary ? " primary" : ""}`;
    button.textContent = label;
    button.addEventListener("click", action);
    return button;
  }

  function renderSearchRecoverySuggestions(recovery) {
    const wrap = document.createElement("div");
    wrap.className = "music-mobile-search-recovery-suggestions";
    const seen = new Set();
    for (const [type, items] of [["歌曲", recovery.tracks], ["歌手", recovery.artists], ["专辑", recovery.albums], ["歌单", recovery.playlists]]) {
      for (const item of items) {
        const key = normalizeSearchComparison(item.value);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const button = document.createElement("button");
        button.type = "button";
        const badge = document.createElement("small");
        badge.textContent = type;
        const text = document.createElement("span");
        const title = document.createElement("strong");
        title.textContent = item.title;
        const meta = document.createElement("em");
        meta.textContent = item.meta;
        text.append(title, meta);
        button.append(badge, text);
        button.addEventListener("click", () => commitMusicSearch(item.value, { remember: true }));
        wrap.append(button);
      }
    }
    return wrap;
  }

  function focusSearchInputForRetry() {
    const input = els.viewContent?.querySelector(".music-mobile-search-input");
    input?.focus();
    input?.select();
  }

  function refreshMountedSearchUi() {
    reconcileTrackPreferences();
    const shell = els.viewContent?.querySelector(".music-mobile-shell.is-search-focused");
    const summary = shell?.querySelector(".music-mobile-search-summary-region");
    const content = shell?.querySelector(".music-mobile-search-content-region");
    const input = shell?.querySelector(".music-mobile-search-input");
    if (!shell || !summary || !content || !input) {
      renderShell();
      return false;
    }
    if (document.activeElement !== input && input.value !== state.query) input.value = state.query;
    const clear = shell.querySelector(".music-mobile-search-clear");
    if (clear) clear.hidden = !state.query;
    const nextSummary = renderSearchSummaryRegion();
    summary.replaceChildren(...nextSummary.childNodes);
    const batchFocus = batchQueue.captureFocus(content);
    content.replaceChildren(renderSearchContent());
    batchQueue.restoreFocus(content, batchFocus);
    refreshMountedSearchSuggestions();
    els.viewTitle.textContent = musicTitle();
    els.viewMeta.textContent = state.status || musicMeta(state.data);
    updatePlaybackUi();
    return true;
  }

  function renderMusicUiPreservingSearch() {
    if (state.searchOpen || state.query) {
      refreshMountedSearchUi();
      return;
    }
    renderShell();
  }

  function renderSearchSuggestionsRegion() {
    const region = document.createElement("div");
    region.className = "music-mobile-search-suggestions";
    region.id = "musicSearchSuggestions";
    region.setAttribute("role", "listbox");
    region.setAttribute("aria-label", "音乐搜索联想");
    if (state.searchSuggestionLoading) {
      const loading = document.createElement("div");
      loading.className = "music-mobile-search-suggestions-loading";
      loading.textContent = "正在查找本地音乐…";
      region.append(loading);
      return region;
    }
    const groups = new Map();
    for (const [index, item] of (state.searchSuggestions || []).entries()) {
      const key = item.group || "music";
      if (!groups.has(key)) groups.set(key, { label: item.groupLabel || "音乐", items: [] });
      groups.get(key).items.push({ item, index });
    }
    for (const group of groups.values()) {
      const section = document.createElement("section");
      section.className = "music-mobile-search-suggestion-group";
      const head = document.createElement("div");
      head.className = "music-mobile-search-suggestion-group-head";
      const label = document.createElement("strong");
      label.textContent = group.label;
      const count = document.createElement("small");
      count.textContent = `${formatNumber(group.items.length)} 条`;
      head.append(label, count);
      section.append(head);
      for (const entry of group.items) section.append(renderSearchSuggestion(entry.item, entry.index));
      region.append(section);
    }
    return region;
  }

  function renderSearchSuggestion(item, index) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `music-mobile-search-suggestion${state.searchSuggestionIndex === index ? " active" : ""}`;
    button.dataset.searchSuggestionIndex = String(index);
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", state.searchSuggestionIndex === index ? "true" : "false");
    const type = document.createElement("small");
    type.textContent = item.type || "音乐";
    const text = document.createElement("span");
    const title = document.createElement("strong");
    appendHighlightedText(title, item.label || item.value || "", state.searchSuggestionQuery, item.highlights);
    const meta = document.createElement("em");
    meta.textContent = item.meta || "搜索本地音乐";
    text.append(title, meta);
    button.append(type, text);
    button.addEventListener("pointerdown", (event) => event.preventDefault());
    button.addEventListener("click", () => activateSearchSuggestion(item));
    return button;
  }

  function activateSearchSuggestion(item) {
    const value = String(item?.commitValue || item?.value || "").trim();
    if (!value) return;
    const input = els.viewContent?.querySelector(".music-mobile-search-input");
    if (input) input.value = value;
    state.searchSuggestions = [];
    state.searchSuggestionIndex = -1;
    state.searchSuggestionLoading = false;
    commitMusicSearch(value, { remember: true });
  }

  function refreshMountedSearchSuggestions() {
    const current = els.viewContent?.querySelector(".music-mobile-search-suggestions");
    if (!current) return;
    const next = renderSearchSuggestionsRegion();
    current.replaceChildren(...next.childNodes);
    const input = els.viewContent?.querySelector(".music-mobile-search-input");
    input?.setAttribute("aria-expanded", current.childElementCount ? "true" : "false");
    window.requestAnimationFrame(() => current.querySelector(".music-mobile-search-suggestion.active")?.scrollIntoView({ block: "nearest" }));
  }

  function renderSearchScopes() {
    const tabs = document.createElement("div");
    tabs.className = "music-mobile-search-scopes";
    for (const item of [
      { scope: "all", label: "综合" },
      { scope: "songs", label: "歌曲" },
      { scope: "lyrics", label: "歌词" },
      { scope: "artists", label: "歌手" },
      { scope: "albums", label: "专辑" },
      { scope: "playlists", label: "歌单" }
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = state.searchScope === item.scope ? "active" : "";
      button.textContent = item.label;
      button.setAttribute("aria-pressed", state.searchScope === item.scope ? "true" : "false");
      button.addEventListener("click", () => switchSearchScope(item.scope));
      tabs.append(button);
    }
    return tabs;
  }

  function renderSearchDiscovery() {
    const discovery = document.createElement("section");
    discovery.className = "music-mobile-search-discovery";
    if (state.searchHistory.length) {
      const history = document.createElement("section");
      history.className = "music-mobile-search-block";
      const head = document.createElement("div");
      head.className = "music-mobile-search-block-head";
      const title = document.createElement("strong");
      title.textContent = "搜索历史";
      const clear = document.createElement("button");
      clear.type = "button";
      clear.textContent = "清空";
      clear.addEventListener("click", clearSearchHistory);
      head.append(title, clear);
      history.append(head, renderSearchHistoryChips(state.searchHistory));
      discovery.append(history);
    }

    discovery.append(renderSearchShortcutBlock());

    const hotItems = searchDiscoveryHotItems();
    if (hotItems.length) discovery.append(renderSearchHotBlock(hotItems));

    const recent = searchDiscoveryRecentTracks();
    if (recent.length) discovery.append(renderSearchRecentBlock(recent));

    const artists = prioritizedFacetItems(artistFacetItems(state.data?.artists || []), "", 12)
      .map((item) => item.name || item.label || item.id)
      .filter((value) => value && !["待识别", "未知歌手"].includes(value))
      .slice(0, 8);
    if (artists.length) {
      const artistBlock = document.createElement("section");
      artistBlock.className = "music-mobile-search-block";
      artistBlock.append(searchDiscoveryBlockHead("本地歌手", "按曲库规模推荐"), renderSearchChips(artists));
      discovery.append(artistBlock);
    }
    return discovery;
  }

  function renderSearchShortcutBlock() {
    const block = document.createElement("section");
    block.className = "music-mobile-search-block music-mobile-search-shortcuts-block";
    block.append(searchDiscoveryBlockHead("快捷入口", "快速缩小搜索范围"));
    const grid = document.createElement("div");
    grid.className = "music-mobile-search-shortcuts";
    for (const item of [
      { label: "搜歌曲", meta: "歌名与文件名", action: () => focusSearchDiscoveryScope("songs") },
      { label: "搜歌词", meta: "歌词全文定位", action: () => focusSearchDiscoveryScope("lyrics") },
      { label: "搜歌手", meta: "歌手与作品", action: () => focusSearchDiscoveryScope("artists") },
      { label: "搜专辑", meta: "专辑与年份", action: () => focusSearchDiscoveryScope("albums") },
      { label: "搜歌单", meta: "我的歌单与智能歌单", action: () => focusSearchDiscoveryScope("playlists") },
      { label: "最近播放", meta: "继续上次听歌", action: () => openSearchDiscoveryCollection("history") },
      { label: "我喜欢", meta: "只看已收藏", action: () => openSearchDiscoveryCollection("favorites") }
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      const label = document.createElement("strong");
      label.textContent = item.label;
      const meta = document.createElement("small");
      meta.textContent = item.meta;
      button.append(label, meta);
      button.addEventListener("click", item.action);
      grid.append(button);
    }
    block.append(grid);
    return block;
  }

  function renderSearchHotBlock(items) {
    const block = document.createElement("section");
    block.className = "music-mobile-search-block music-mobile-search-hot-block";
    block.append(searchDiscoveryBlockHead("本地热搜", "按播放次数生成"));
    const list = document.createElement("div");
    list.className = "music-mobile-search-hot-list";
    items.slice(0, 6).forEach((track, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = index < 3 ? "leading" : "";
      const rank = document.createElement("b");
      rank.textContent = String(index + 1).padStart(2, "0");
      const text = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = track.title || "未知歌曲";
      const meta = document.createElement("small");
      meta.textContent = [track.artist || "未知歌手", track.playCount ? `播放 ${formatNumber(track.playCount)} 次` : "本地曲库"].join(" · ");
      text.append(title, meta);
      const action = document.createElement("em");
      action.textContent = "搜索";
      button.append(rank, text, action);
      button.addEventListener("click", () => commitMusicSearch(track.title, { remember: true }));
      list.append(button);
    });
    block.append(list);
    return block;
  }

  function renderSearchRecentBlock(tracks) {
    const block = document.createElement("section");
    block.className = "music-mobile-search-block music-mobile-search-recent-block";
    block.append(searchDiscoveryBlockHead("最近播放", "点歌曲直接续播", () => openSearchDiscoveryCollection("history")));
    const rail = document.createElement("div");
    rail.className = "music-mobile-search-recent-rail";
    tracks.slice(0, 8).forEach((track) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "music-mobile-search-recent-card";
      button.append(renderCover(track, "tiny"));
      const text = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = track.title || "未知歌曲";
      const meta = document.createElement("small");
      meta.textContent = track.artist || "未知歌手";
      text.append(title, meta);
      button.append(text);
      button.addEventListener("click", () => playSearchDiscoveryTrack(track, tracks));
      rail.append(button);
    });
    block.append(rail);
    return block;
  }

  function searchDiscoveryBlockHead(label, hint, action = null) {
    const head = document.createElement("div");
    head.className = "music-mobile-search-block-head";
    const title = document.createElement("strong");
    title.textContent = label;
    if (!action) {
      const meta = document.createElement("small");
      meta.textContent = hint;
      head.append(title, meta);
      return head;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = hint;
    button.addEventListener("click", action);
    head.append(title, button);
    return head;
  }

  function searchDiscoveryHotItems() {
    const summary = state.summary || state.data?.summary || {};
    const primary = Array.isArray(summary.topPlayed) ? summary.topPlayed : [];
    const fallback = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    const seen = new Set();
    return [...primary, ...fallback].filter((track) => {
      const key = normalizeSearchComparison(track?.title);
      if (!track?.id || !key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 6);
  }

  function searchDiscoveryRecentTracks() {
    const summary = state.summary || state.data?.summary || {};
    const recent = Array.isArray(summary.recent) ? summary.recent : [];
    if (recent.length) return recent.slice(0, 8);
    return state.current?.id ? [state.current] : [];
  }

  function focusSearchDiscoveryScope(scope) {
    cancelMusicPagination();
    const nextScope = normalizeSearchScope(scope, "library");
    state.mode = nextScope === "artists" ? "artists" : nextScope === "albums" ? "albums" : "library";
    state.searchScope = nextScope;
    state.searchOpen = true;
    renderShell();
    window.requestAnimationFrame(() => {
      const input = els.viewContent?.querySelector(".music-mobile-search-input");
      if (!input) return;
      input.placeholder = searchScopePlaceholder(nextScope);
      input.focus();
    });
  }

  function openSearchDiscoveryCollection(kind) {
    state.searchOpen = false;
    state.searchScope = "all";
    if (kind === "history") {
      updateListParams({ mode: "history", query: "", favorite: false }, { resetSearch: true });
      return;
    }
    updateListParams({ mode: "library", query: "", favorite: true }, { resetSearch: true });
  }

  function playSearchDiscoveryTrack(track, tracks) {
    if (!track?.id) return;
    const queue = (Array.isArray(tracks) ? tracks : []).map(item => trackPreferences.clone(item));
    openTrack(track.id, { autoplay: true, queue }).catch(() => {});
  }

  function searchScopePlaceholder(scope) {
    return {
      songs: "搜索歌名或文件名",
      lyrics: "输入一句歌词",
      artists: "搜索歌手",
      albums: "搜索专辑",
      playlists: "搜索我的歌单或智能歌单"
    }[scope] || "搜索歌曲、歌手、专辑或歌单";
  }

  function searchPlaylistMatches(query = state.query) {
    const needle = normalizeSearchComparison(query);
    if (!needle) return [];
    const terms = needle.split(" ").filter(Boolean);
    const candidates = [
      ...(state.playlists || []).map((item) => ({ kind: "user", item })),
      ...(state.smartPlaylists || []).map((item) => ({ kind: "smart", item }))
    ];
    return candidates.map((candidate, index) => {
      const name = normalizeSearchComparison(candidate.item?.name);
      const description = normalizeSearchComparison(candidate.item?.description);
      const combined = `${name} ${description}`.trim();
      const score = name === needle
        ? 12000
        : name.startsWith(needle)
          ? 7000
          : name.includes(needle)
            ? 5000
            : description.includes(needle)
              ? 2200
              : terms.length > 1 && terms.every((term) => combined.includes(term))
                ? 1600
                : 0;
      return { ...candidate, index, score };
    }).filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score || left.index - right.index);
  }

  function renderPlaylistSearchResults(options = {}) {
    const matches = Array.isArray(options.matches) ? options.matches : searchPlaylistMatches(state.query);
    const visible = options.preview ? matches.slice(0, 5) : matches;
    const rail = document.createElement("div");
    rail.className = `music-mobile-search-playlist-list${options.preview ? " is-preview" : ""}`;
    for (const match of visible) rail.append(renderPlaylistSearchCard(match));
    const group = renderSearchResultGroup("playlists", "歌单", `${formatNumber(matches.length)} 个`, rail, {
      onMore: options.preview && matches.length > visible.length ? () => switchSearchScope("playlists") : null
    });
    group.classList.add("music-mobile-search-playlist-results");
    if (!options.collapsible) {
      group.querySelector(".music-mobile-search-result-group-toggle")?.remove();
      group.classList.remove("is-collapsed");
      if (!group.querySelector(".music-mobile-search-playlist-list")) group.append(rail);
    }
    return group;
  }

  function renderPlaylistSearchCard(match) {
    const playlist = match.item || {};
    const button = document.createElement("button");
    button.type = "button";
    button.className = `music-mobile-search-playlist-card type-${match.kind}`;
    const badge = document.createElement("b");
    badge.textContent = match.kind === "smart" ? (playlist.badge || "Mix") : "歌单";
    const text = document.createElement("span");
    const name = document.createElement("strong");
    appendHighlightedText(name, playlist.name || "未命名歌单", state.query);
    const description = document.createElement("small");
    description.textContent = playlist.description || (match.kind === "smart" ? "自动更新的智能歌单" : "我的歌单");
    text.append(name, description);
    const count = document.createElement("em");
    count.textContent = `${formatNumber(playlist.trackCount || 0)} 首`;
    button.append(badge, text, count);
    button.addEventListener("click", () => openPlaylistSearchMatch(match));
    return button;
  }

  function openPlaylistSearchMatch(match) {
    const playlist = match?.item;
    if (!playlist?.id) return;
    updateListParams({
      mode: match.kind === "smart" ? "smart" : "playlist",
      smartId: match.kind === "smart" ? playlist.id : "",
      playlistId: match.kind === "user" ? playlist.id : "",
      query: "",
      favorite: false,
      artistId: "",
      albumId: "",
      genre: "",
      language: ""
    }, { resetSearch: true });
  }

  function renderSearchOverview() {
    const overview = document.createElement("section");
    overview.className = "music-mobile-search-overview";
    const data = state.searchOverview || emptySearchOverview();
    if (data.loading) {
      const loading = document.createElement("div");
      loading.className = "music-mobile-search-overview-loading";
      loading.textContent = "正在整理歌手和专辑…";
      overview.append(loading);
      return overview;
    }
    if (data.error) {
      const error = document.createElement("small");
      error.className = "music-mobile-search-overview-note";
      error.textContent = data.error;
      overview.append(error);
      return overview;
    }

    const best = bestSearchMatch(data);
    if (best) {
      overview.append(
        renderSearchOverviewHead("最佳匹配", `${best.label} · 智能识别`, () => switchSearchScope(best.scope)),
        renderBestSearchMatch(best)
      );
    }

    const artists = (Array.isArray(data.artists) ? data.artists : [])
      .filter((artist) => best?.type !== "artist" || artist.id !== best.item.id);
    if (artists.length) {
      const relatedArtistTotal = Math.max(artists.length, Number(data.artistTotal || 0) - (best?.type === "artist" ? 1 : 0));
      const rail = document.createElement("div");
      rail.className = "music-mobile-search-artist-rail";
      artists.slice(0, 4).forEach((artist) => rail.append(renderRelatedArtistMatch(artist)));
      overview.append(renderSearchResultGroup("artists", "相关歌手", `${formatNumber(relatedArtistTotal)} 位`, rail, {
        onMore: () => switchSearchScope("artists"),
        collapsible: false
      }));
    }

    const albums = (Array.isArray(data.albums) ? data.albums : [])
      .filter((album) => best?.type !== "album" || album.id !== best.item.id);
    if (albums.length) {
      const relatedAlbumTotal = Math.max(albums.length, Number(data.albumTotal || 0) - (best?.type === "album" ? 1 : 0));
      const rail = document.createElement("div");
      rail.className = "music-mobile-search-album-rail";
      albums.slice(0, 6).forEach((album) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "music-mobile-search-album-match";
        card.append(renderCover(album, "tiny"));
        const text = document.createElement("span");
        const title = document.createElement("strong");
        appendSearchHighlightedText(title, album.title || "未知专辑", album, "title");
        const meta = document.createElement("small");
        appendSearchHighlightedText(meta, album.artistName || "未知歌手", album, "artist");
        text.append(title, meta);
        card.append(text);
        card.addEventListener("click", () => updateListParams({
          mode: "library",
          query: "",
          artistId: album.artistId || "",
          albumId: album.id,
          genre: "",
          language: ""
        }, { resetSearch: true }));
        rail.append(card);
      });
      overview.append(renderSearchResultGroup("albums", "相关专辑", `${formatNumber(relatedAlbumTotal)} 张`, rail, {
        onMore: () => switchSearchScope("albums"),
        collapsible: false
      }));
    }
    const playlists = searchPlaylistMatches(state.query)
      .filter((match) => best?.type !== "playlist" || match.kind !== best.playlistKind || match.item.id !== best.item.id);
    if (playlists.length) overview.append(renderPlaylistSearchResults({ preview: true, collapsible: true, matches: playlists }));
    return overview;
  }

  function bestSearchMatch(data) {
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    const artists = Array.isArray(data?.artists) ? data.artists : [];
    const albums = Array.isArray(data?.albums) ? data.albums : [];
    const playlists = searchPlaylistMatches(state.query);
    const candidates = [
      ...tracks.slice(0, 6).map((item, index) => ({ type: "track", scope: "songs", label: "歌曲", item, index, score: searchEntityScore("track", item) })),
      ...state.lyricSearch.matches.slice(0, 3).map((item, index) => ({ type: "lyric", scope: "lyrics", label: "歌词", item, index, score: 920 + Math.min(60, String(item.text || "").length) })),
      ...artists.slice(0, 4).map((item, index) => ({ type: "artist", scope: "artists", label: "歌手", item, index, score: searchEntityScore("artist", item) })),
      ...albums.slice(0, 6).map((item, index) => ({ type: "album", scope: "albums", label: "专辑", item, index, score: searchEntityScore("album", item) })),
      ...playlists.slice(0, 5).map((match, index) => ({ type: "playlist", scope: "playlists", label: "歌单", item: match.item, playlistKind: match.kind, index, score: match.score }))
    ].filter((item) => item.score > 0);
    return candidates.sort((left, right) => right.score - left.score || left.index - right.index)[0] || null;
  }

  function searchEntityScore(type, item) {
    const scores = item?.searchMatch?.scores || {};
    if (type === "artist") return Number(scores.name || 0) + 40;
    if (type === "album") return Math.max(Number(scores.title || 0) + 30, Number(scores.artist || 0) * 0.72);
    return Math.max(
      Number(scores.title || 0) + 60,
      Number(scores.artist || 0) * 0.72,
      Number(scores.album || 0) * 0.68,
      Number(scores.fileName || 0) * 0.5
    );
  }

  function renderBestSearchMatch(best) {
    const item = best.type === "lyric" ? best.item.track : best.item;
    const versionGroup = best.type === "track" ? searchVersionGroupForTrack(item) : null;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `music-mobile-search-best-match type-${best.type}${best.type === "artist" ? " no-art" : ""}`;
    if (best.type === "playlist") {
      const avatar = document.createElement("b");
      avatar.className = "music-mobile-search-best-avatar playlist";
      avatar.textContent = best.playlistKind === "smart" ? (item.badge || "Mix") : "歌单";
      card.append(avatar);
    } else if (best.type !== "artist") {
      card.append(renderCover(item, "tiny"));
    }
    const text = document.createElement("span");
    const title = document.createElement("strong");
    const titleValue = ["artist", "playlist"].includes(best.type) ? item.name : item.title;
    if (best.type === "playlist") appendHighlightedText(title, titleValue || "未命名歌单", state.query);
    else appendSearchHighlightedText(title, titleValue || `未知${best.label}`, item, best.type === "artist" ? "name" : "title");
    const meta = document.createElement("small");
    if (best.type === "artist") {
      meta.textContent = [item.language || "其他", `${formatNumber(item.trackCount || 0)} 首`, `${formatNumber(item.albumCount || 0)} 专辑`].join(" · ");
    } else if (best.type === "playlist") {
      meta.textContent = [best.playlistKind === "smart" ? "智能歌单" : "我的歌单", `${formatNumber(item.trackCount || 0)} 首`, item.description || ""].filter(Boolean).join(" · ");
    } else if (best.type === "album") {
      appendSearchHighlightedText(meta, [item.artistName || "未知歌手", `${formatNumber(item.trackCount || 0)} 首`].join(" · "), item, "artist");
    } else if (best.type === "lyric") {
      appendHighlightedText(meta, best.item.text || "歌词命中", state.query, best.item.highlights);
    } else {
      appendSearchHighlightedText(meta, [item.artist || "未知歌手", item.album || "未知专辑"].join(" · "), item, "artist");
      if (versionGroup?.tracks?.length > 1) meta.append(document.createTextNode(` · ${formatNumber(versionGroup.tracks.length)} 个版本`));
      const preferenceLabel = versionGroupPreferenceLabel(versionGroup, item);
      if (preferenceLabel) meta.append(document.createTextNode(` · ${preferenceLabel}`));
    }
    text.append(title, meta);
    const badge = document.createElement("em");
    badge.textContent = best.type === "track"
      ? "立即播放"
      : best.type === "lyric"
        ? `${formatClock(best.item.timeMs)} 播放`
        : "查看";
    card.append(text, badge);
    card.addEventListener("click", () => openBestSearchMatch(best));
    if (!versionGroup || versionGroup.tracks.length < 2) return card;
    const stack = document.createElement("section");
    stack.className = "music-mobile-search-best-stack";
    const versionsHead = document.createElement("div");
    versionsHead.className = "music-mobile-search-version-head";
    const label = document.createElement("strong");
    label.textContent = "选择版本";
    const count = document.createElement("small");
    count.textContent = `${formatNumber(versionGroup.tracks.length)} 个版本可直接播放`;
    versionsHead.append(label, count);
    stack.append(card, versionsHead, renderSearchVersionChoices(versionGroup, true));
    return stack;
  }

  function openBestSearchMatch(best) {
    if (best.type === "lyric") {
      openLyricSearchMatch(best.item).catch(() => {});
      return;
    }
    const item = best.item;
    if (best.type === "track") {
      const versionGroup = searchVersionGroupForTrack(item);
      playSearchTrackVersion(preferredTrackForVersionGroup(versionGroup, item), versionGroup?.tracks || [item]);
      return;
    }
    if (best.type === "playlist") {
      openPlaylistSearchMatch({ kind: best.playlistKind, item });
      return;
    }
    updateListParams({
      mode: "library",
      searchScope: "all",
      query: "",
      artistId: best.type === "artist" ? item.id : item.artistId || "",
      albumId: best.type === "album" ? item.id : "",
      genre: "",
      language: best.type === "artist" ? item.language || "" : ""
    }, { resetSearch: true });
  }

  function currentSearchVersionGroups(tracks = state.data?.tracks, previousTracks = null) {
    if (!Array.isArray(tracks) || tracks !== state.data?.tracks || state.mode !== "library" || !state.query) {
      return buildTrackVersionGroups(tracks);
    }
    const cached = searchVersionGroupingByTracks.get(tracks);
    if (cached) return cached(tracks);
    const groupTracks = searchVersionGroupingByTracks.get(previousTracks) || createTrackVersionGrouping();
    const groups = groupTracks(tracks, previousTracks);
    searchVersionGroupingByTracks.delete(previousTracks);
    searchVersionGroupingByTracks.set(tracks, groupTracks);
    return groups;
  }

  function searchVersionGroupForTrack(track) {
    if (!track?.id) return null;
    return findTrackVersionGroup(currentSearchVersionGroups(), track.id);
  }

  function versionPreferenceKey(groupKey) {
    const activeUrl = String(getActiveUrl() || "").replace(/\/+$/u, "");
    const key = String(groupKey || "").trim();
    return activeUrl && key ? `${activeUrl}|${key}` : "";
  }

  function preferredTrackForVersionGroup(group, fallback = null) {
    const tracks = Array.isArray(group?.tracks) ? group.tracks : [];
    const defaultTrack = fallback?.id && tracks.some((track) => track.id === fallback.id)
      ? fallback
      : group?.primary || tracks[0] || fallback;
    if (tracks.length < 2) return defaultTrack;
    return rememberedTrackForVersionGroup(group)
      || selectTrackByVersionStrategy(tracks, state.versionStrategy, defaultTrack);
  }

  function rememberedTrackForVersionGroup(group) {
    const tracks = Array.isArray(group?.tracks) ? group.tracks : [];
    if (!state.rememberVersionChoices || tracks.length < 2) return null;
    const preference = state.versionPreferences?.[versionPreferenceKey(group.key)];
    return tracks.find((track) => track.id === preference?.trackId) || null;
  }

  function versionGroupPreferenceBadge(group) {
    if (rememberedTrackForVersionGroup(group)) return "已记住";
    return versionStrategyLabel(state.versionStrategy);
  }

  function versionGroupPreferenceLabel(group, fallback = null) {
    const preferred = preferredTrackForVersionGroup(group, fallback || group?.primary);
    if (!preferred?.id || Number(group?.tracks?.length || 0) < 2) return "";
    return `${versionGroupPreferenceBadge(group)} · ${getTrackVersionInfo(preferred).label}`;
  }

  function renderSearchVersionChoices(group, compact = false) {
    const list = document.createElement("div");
    list.className = compact ? "music-mobile-search-version-rail" : "music-mobile-search-version-list";
    const options = {
      compact,
      preferredId: preferredTrackForVersionGroup(group, group.primary)?.id,
      preferenceBadge: versionGroupPreferenceBadge(group)
    };
    for (const track of group.tracks) list.append(renderSearchVersionChoice(track, group, options));
    return list;
  }

  function renderSearchVersionChoice(track, group, options) {
    const info = getTrackVersionInfo(track);
    const isPreferred = group.tracks.length > 1 && options.preferredId === track.id;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `music-mobile-search-version-choice${options.compact ? " is-compact" : ""}${isPreferred ? " preferred" : ""}${state.current?.id === track.id ? " active" : ""}`;
    button.dataset.trackVersionId = track.id || "";
    const text = document.createElement("span");
    const labelLine = document.createElement("span");
    labelLine.className = "music-mobile-search-version-choice-label";
    const label = document.createElement("strong");
    label.textContent = info.label;
    labelLine.append(label);
    if (isPreferred) {
      const preferredBadge = document.createElement("i");
      preferredBadge.textContent = options.preferenceBadge;
      labelLine.append(preferredBadge);
    }
    const meta = document.createElement("small");
    meta.textContent = versionChoiceMeta(track);
    text.append(labelLine, meta);
    const duration = document.createElement("em");
    duration.textContent = formatClock(track.durationMs || 0);
    button.append(text, duration);
    button.setAttribute("aria-label", `播放${info.label}：${track.title || group.baseTitle || "歌曲"}`);
    button.addEventListener("click", () => playSearchTrackVersion(track, group.tracks));
    return button;
  }

  function versionChoiceMeta(track) {
    const album = String(track?.album || "").trim();
    return [album && album !== "_单曲" ? album : "单曲", track?.favorite ? "已收藏" : "", ratingLabel(track?.rating)]
      .filter(Boolean)
      .join(" · ");
  }

  function playSearchTrackVersion(track, tracks) {
    if (!track?.id) return;
    const versions = (Array.isArray(tracks) ? tracks : []).filter((item) => item?.id).map((item) => trackPreferences.clone(item));
    rememberTrackVersionChoice(track, versions);
    const searchQueue = preferredSearchQueue(state.data?.tracks, track);
    const queue = searchQueue.length ? searchQueue : versions.length ? versions : [trackPreferences.clone(track)];
    openTrack(track.id, { autoplay: true, queue }).catch(() => {});
  }

  function rememberTrackVersionChoice(track, tracks) {
    if (!state.rememberVersionChoices || !track?.id) return;
    const group = findTrackVersionGroup(buildTrackVersionGroups(tracks), track.id);
    if (!group || group.tracks.length < 2) return;
    const key = versionPreferenceKey(group.key);
    if (!key) return;
    state.versionPreferences = pruneVersionPreferences({
      ...(state.versionPreferences || {}),
      [key]: {
        trackId: track.id,
        label: getTrackVersionInfo(track).label,
        updatedAt: Date.now()
      }
    });
    writeVersionPreferencesPreference(state.versionPreferences);
  }

  function renderRelatedArtistMatch(artist) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "music-mobile-search-related-artist";
    const avatar = document.createElement("b");
    avatar.textContent = Array.from(artist.name || "?")[0] || "?";
    const text = document.createElement("span");
    const name = document.createElement("strong");
    appendSearchHighlightedText(name, artist.name || "未知歌手", artist, "name");
    const meta = document.createElement("small");
    meta.textContent = `${formatNumber(artist.trackCount || 0)} 首`;
    text.append(name, meta);
    card.append(avatar, text);
    card.addEventListener("click", () => openBestSearchMatch({ type: "artist", item: artist }));
    return card;
  }

  function renderSearchOverviewHead(titleText, metaText, onMore) {
    const head = document.createElement("div");
    head.className = "music-mobile-search-overview-head";
    const text = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = titleText;
    const meta = document.createElement("small");
    meta.textContent = metaText;
    text.append(title, meta);
    const more = document.createElement("button");
    more.type = "button";
    more.textContent = "查看全部";
    more.addEventListener("click", onMore);
    head.append(text, more);
    return head;
  }

  function renderSearchResultGroup(key, titleText, metaText, content, options = {}) {
    const groupKey = String(key || "group");
    const collapsible = options.collapsible !== false;
    const collapsed = collapsible && state.searchCollapsedGroups.has(groupKey);
    const section = document.createElement("section");
    section.className = `music-mobile-search-result-group${collapsed ? " is-collapsed" : ""}`;
    section.dataset.searchResultGroup = groupKey;
    const head = document.createElement("div");
    head.className = "music-mobile-search-overview-head music-mobile-search-result-group-head";
    const text = document.createElement("span");
    const title = document.createElement("strong");
    title.textContent = titleText;
    const meta = document.createElement("small");
    meta.textContent = metaText;
    text.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "music-mobile-search-result-group-actions";
    if (typeof options.onPlay === "function") {
      const play = document.createElement("button");
      play.type = "button";
      play.className = "music-mobile-search-result-group-play";
      play.textContent = options.playLabel || "播放全部";
      play.addEventListener("click", options.onPlay);
      actions.append(play);
    }
    if (typeof options.onMore === "function") {
      const more = document.createElement("button");
      more.type = "button";
      more.textContent = "查看全部";
      more.addEventListener("click", options.onMore);
      actions.append(more);
    }
    if (collapsible) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "music-mobile-search-result-group-toggle";
      toggle.textContent = collapsed ? "展开" : "收起";
      toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
      toggle.setAttribute("aria-label", `${collapsed ? "展开" : "收起"}${titleText}`);
      toggle.addEventListener("click", () => toggleSearchResultGroup(groupKey));
      actions.append(toggle);
    }
    head.append(text, actions);
    section.append(head);
    if (!collapsed && content) section.append(content);
    return section;
  }

  function toggleSearchResultGroup(key) {
    const groupKey = String(key || "group");
    if (state.searchCollapsedGroups.has(groupKey)) state.searchCollapsedGroups.delete(groupKey);
    else state.searchCollapsedGroups.add(groupKey);
    refreshMountedSearchUi();
  }

  function renderSearchSongResults(options = {}) {
    const preview = Boolean(options.preview);
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    const versionGroups = currentSearchVersionGroups(tracks);
    const visibleGroups = preview ? versionGroups.slice(0, 5) : versionGroups;
    const content = renderTrackList({
      tracks: visibleGroups.map((item) => item.primary).filter(Boolean),
      versionGroups: visibleGroups,
      showLoadMore: !preview,
      batchQueue: !preview
    });
    const group = renderSearchResultGroup("songs", "歌曲", searchVersionGroupMeta(versionGroups, tracks.length), content, {
      onPlay: tracks.length ? playSearchResults : null,
      onMore: preview && (versionGroups.length > visibleGroups.length || state.hasMore) ? () => switchSearchScope("songs") : null,
      collapsible: Boolean(options.collapsible)
    });
    group.classList.add("music-mobile-search-song-results");
    if (!options.collapsible) {
      group.querySelector(".music-mobile-search-result-group-toggle")?.remove();
      group.classList.remove("is-collapsed");
      if (!group.querySelector(".music-mobile-list")) group.append(content);
    }
    const section = group;
    return section;
  }

  function searchVersionGroupMeta(groups, trackCount) {
    const versionGroups = (Array.isArray(groups) ? groups : []).filter((item) => item.tracks?.length > 1);
    if (groups.length === 1 && versionGroups.length === 1) {
      return `1 首歌曲 · ${formatNumber(versionGroups[0].tracks.length)} 个版本`;
    }
    if (versionGroups.length) return `${formatNumber(groups.length)} 首歌曲 · ${formatNumber(versionGroups.length)} 组多版本`;
    return `${formatNumber(trackCount || groups.length)} 首匹配`;
  }

  function renderLyricSearchResults(options = {}) {
    const preview = Boolean(options.preview);
    const metaText = state.lyricSearch.loading
      ? "正在搜索歌词"
      : `${formatNumber(state.lyricSearch.total || 0)} 首歌曲命中`;
    const content = document.createElement("div");
    content.className = "music-mobile-search-result-group-body";
    if (state.lyricSearch.loading) {
      const loading = document.createElement("div");
      loading.className = "music-mobile-search-overview-loading";
      loading.textContent = "正在定位歌词中的命中句…";
      content.append(loading);
    } else if (state.lyricSearch.error) {
      content.append(messageBox(state.lyricSearch.error));
    } else {
      const allMatches = state.lyricSearch.matches || [];
      const matches = preview ? allMatches.slice(0, 3) : allMatches;
      if (!matches.length) {
        if (!preview) content.append(messageBox("没有找到包含这段文字的歌词"));
      } else {
        const list = document.createElement("div");
        list.className = "music-mobile-lyric-search-list";
        matches.forEach((match) => list.append(renderLyricSearchMatch(match)));
        content.append(list);
      }
      if (!preview && state.lyricSearch.hasMore) {
        const more = document.createElement("button");
        more.type = "button";
        more.className = "music-mobile-load-more";
        more.disabled = state.lyricSearch.loadingMore;
        more.textContent = state.lyricSearch.loadingMore
          ? "正在加载更多歌词…"
          : `加载更多（已显示 ${formatNumber(state.lyricSearch.matches.length)} 首）`;
        more.addEventListener("click", () => loadLyricSearchResults(null, {
          limit: 40,
          offset: state.lyricSearch.matches.length,
          append: true,
          mounted: true
        }).catch(() => {}));
        content.append(more);
      }
    }
    const group = renderSearchResultGroup("lyrics", preview ? "歌词命中" : "歌词", metaText, content, {
      onMore: preview && state.lyricSearch.total ? () => switchSearchScope("lyrics") : null,
      collapsible: Boolean(options.collapsible)
    });
    group.classList.add("music-mobile-lyric-search-results");
    if (preview) group.classList.add("is-preview");
    if (!options.collapsible) {
      group.querySelector(".music-mobile-search-result-group-toggle")?.remove();
      group.classList.remove("is-collapsed");
      if (!group.querySelector(".music-mobile-search-result-group-body")) group.append(content);
    }
    return group;
  }

  function renderLyricSearchMatch(match) {
    const track = match?.track || {};
    const card = document.createElement("button");
    card.type = "button";
    card.className = "music-mobile-lyric-search-card";
    card.append(renderCover(track, "tiny"));
    const body = document.createElement("span");
    body.className = "music-mobile-lyric-search-body";
    const title = document.createElement("strong");
    title.textContent = track.title || "未知歌曲";
    const trackMeta = document.createElement("small");
    trackMeta.textContent = [track.artist || "未知歌手", track.album || "未知专辑"].join(" · ");
    const context = document.createElement("span");
    context.className = "music-mobile-lyric-search-context";
    if (match.before) context.append(lyricSearchContextLine(match.before));
    context.append(lyricSearchContextLine(match.text || "歌词命中", { active: true, highlights: match.highlights }));
    if (match.after) context.append(lyricSearchContextLine(match.after));
    body.append(title, trackMeta, context);
    const time = document.createElement("em");
    time.textContent = formatClock(match.timeMs);
    card.append(body, time);
    card.setAttribute("aria-label", `从 ${formatClock(match.timeMs)} 播放 ${track.title || "歌曲"}`);
    card.addEventListener("click", () => openLyricSearchMatch(match).catch(() => {}));
    return card;
  }

  function lyricSearchContextLine(value, options = {}) {
    const line = document.createElement(options.active ? "strong" : "small");
    appendHighlightedText(line, value, state.query, options.highlights);
    return line;
  }

  async function openLyricSearchMatch(match) {
    const track = match?.track;
    if (!track?.id) return;
    const queue = [];
    const seen = new Set();
    for (const item of state.lyricSearch.matches || []) {
      if (!item?.track?.id || seen.has(item.track.id)) continue;
      seen.add(item.track.id);
      queue.push(item.track);
    }
    await openTrack(track.id, {
      autoplay: true,
      queue,
      seekMs: Math.max(0, Number(match.timeMs || 0)),
      openLyrics: true
    });
  }

  function switchSearchScope(scope) {
    cancelMusicPagination();
    const nextScope = normalizeSearchScope(scope, "library");
    if (["all", "songs", "lyrics", "playlists"].includes(nextScope) && state.mode === "library") {
      const previousScope = state.searchScope;
      state.searchScope = nextScope;
      replaceViewParams?.("music", musicRouteParams(), { replaceHistory: true });
      if (["lyrics", "playlists"].includes(nextScope)) {
        mountedSearchController?.abort();
        state.loading = false;
        state.status = "";
      }
      refreshMountedSearchUi();
      if (["lyrics", "playlists"].includes(previousScope) && !["lyrics", "playlists"].includes(nextScope)) {
        refreshMountedSearchResults(state.query).catch(() => {});
        return;
      }
      if (nextScope === "playlists") {
        if (!searchPlaylistMatches(state.query).length) loadSearchRecovery(state.query).catch(() => {});
        return;
      }
      if (["all", "lyrics"].includes(nextScope)) {
        const neededLimit = nextScope === "lyrics" ? 40 : 4;
        if (state.lyricSearch.limit < neededLimit || (!state.lyricSearch.loading && !state.lyricSearch.matches.length && !state.lyricSearch.error)) {
          loadLyricSearchResults(null, { limit: neededLimit, mounted: true })
            .then(() => {
              if (nextScope === "lyrics" && state.searchScope === "lyrics" && !state.lyricSearch.matches.length) {
                return loadSearchRecovery(state.query);
              }
              return null;
            })
            .catch(() => {});
        }
      }
      return;
    }
    const mode = nextScope === "artists" ? "artists" : nextScope === "albums" ? "albums" : "library";
    updateListParams({
      mode,
      searchScope: nextScope,
      query: state.query,
      favorite: false,
      artistId: "",
      albumId: "",
      genre: "",
      language: ""
    }, { preserveScroll: false });
  }

  function renderSearchChips(items = []) {
    const chips = document.createElement("div");
    chips.className = "music-mobile-search-chips";
    for (const value of items) {
      const text = String(value || "").trim();
      if (!text) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.addEventListener("click", () => commitMusicSearch(text, { remember: true }));
      chips.append(button);
    }
    return chips;
  }

  function renderSearchHistoryChips(items = []) {
    const chips = document.createElement("div");
    chips.className = "music-mobile-search-history-chips";
    for (const value of items) {
      const text = String(value || "").trim();
      if (!text) continue;
      const chip = document.createElement("span");
      chip.className = "music-mobile-search-history-chip";
      const query = document.createElement("button");
      query.type = "button";
      query.className = "music-mobile-search-history-query";
      query.textContent = text;
      query.addEventListener("click", () => commitMusicSearch(text, { remember: true }));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "music-mobile-search-history-remove";
      remove.textContent = "删除";
      remove.setAttribute("aria-label", `删除搜索记录 ${text}`);
      remove.addEventListener("click", () => removeSearchHistoryQuery(text));
      chip.append(query, remove);
      chips.append(chip);
    }
    return chips;
  }

  function searchSortHint() {
    if (state.searchScope === "lyrics") return "点击命中歌词，可从对应时间开始播放并自动打开歌词页。";
    if (state.searchScope === "playlists") return "同时查找我的歌单与系统生成的智能歌单，点击即可打开。";
    if (state.data?.correctedQuery) {
      return `已自动纠正为“${state.data.correctedQuery}”，并按歌名、歌手、专辑与常听程度排序。`;
    }
    if (state.data?.searchMode === "phonetic") {
      return "已识别拼音或首字母；完整歌名、歌手和专辑匹配仍会优先显示。";
    }
    if (state.data?.relevance) return "排序依据：完整匹配优先，其次看歌名、歌手、专辑，并参考播放次数。";
    return {
      title: "当前按歌名排序，适合快速定位首字母附近的歌曲。",
      artist: "当前按歌手排序，同一歌手的结果会排在一起。",
      duration: "当前按时长从长到短排序。",
      played: "当前优先显示最近播放过的结果。",
      favorite: "当前优先显示已经收藏的结果。",
      rating: "当前优先显示评分更高的结果。"
    }[state.sort] || "当前按专辑顺序排列搜索结果。";
  }

  function shouldShowSearchSortHint() {
    return ["lyrics", "playlists"].includes(state.searchScope)
      || Boolean(state.data?.correctedQuery);
  }

  function trackSearchMatchLabel(track, query) {
    const needle = normalizeSearchComparison(query);
    if (!needle) return "综合匹配";
    const fields = [
      ["歌名", track?.title],
      ["歌手", track?.artist],
      ["专辑", track?.album],
      ["文件名", track?.fileName]
    ].map(([label, value]) => [label, normalizeSearchComparison(value)]);
    const exact = fields.find(([, value]) => value === needle);
    if (exact) return `${exact[0]}完全匹配`;
    const included = fields.find(([, value]) => value.includes(needle));
    if (included) return `匹配${included[0]}`;
    const terms = needle.split(" ").filter(Boolean);
    const partial = terms.length > 1
      ? fields.find(([, value]) => terms.every((term) => value.includes(term)))
      : null;
    if (partial) return `匹配${partial[0]}`;
    const matchedField = {
      title: "歌名",
      artist: "歌手",
      album: "专辑",
      fileName: "文件名"
    }[track?.searchMatch?.field] || "";
    if (state.data?.correctedQuery) return matchedField ? `容错${matchedField}` : "容错匹配";
    if (state.data?.searchMode === "phonetic") return matchedField ? `拼音${matchedField}` : "拼音匹配";
    return "综合匹配";
  }

  function renderFacetFilters() {
    const wrap = document.createElement("section");
    wrap.id = "music-library-filter-overlay";
    wrap.className = "music-mobile-library-filter-overlay";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "筛选歌曲");
    const artists = Array.isArray(state.data?.artists) ? state.data.artists : [];
    const albums = Array.isArray(state.data?.albums) ? state.data.albums : [];
    const genres = Array.isArray(state.data?.genres) ? state.data.genres : [];
    const languages = Array.isArray(state.data?.languages) ? state.data.languages : (state.summary?.languages || []);
    const activeFilters = [state.language, state.genre, state.artistId, state.albumId].filter(Boolean).length;
    const head = document.createElement("header");
    head.className = "music-mobile-library-filter-head";
    const back = symbolButton("arrow-back", closeFacetFilters, false, "music-mobile-library-filter-back", "返回全部歌曲");
    const title = document.createElement("strong");
    title.textContent = "筛选歌曲";
    const trailing = document.createElement(activeFilters ? "button" : "span");
    trailing.className = activeFilters ? "music-mobile-library-filter-reset" : "music-mobile-library-filter-spacer";
    if (activeFilters) {
      trailing.type = "button";
      trailing.textContent = "重置";
      trailing.addEventListener("click", () => updateListParams({
        language: "",
        genre: "",
        artistId: "",
        albumId: "",
        mode: "library"
      }));
    } else {
      trailing.setAttribute("aria-hidden", "true");
    }
    head.append(back, title, trailing);
    const body = document.createElement("div");
    body.className = "music-mobile-library-filter-content";
    if (artists.length) {
      body.append(renderFacetRow("歌手", artistFacetItems(artists), state.artistId, (id) => {
        updateListParams({ artistId: id, albumId: "", mode: "library" });
      }));
    }
    if (languages.length) {
      body.append(renderFacetRow("语种", languageFacetItems(languages), state.language, (id) => {
        updateListParams({ language: id, artistId: "", albumId: "", genre: "", mode: "library" });
      }));
    }
    if (genres.length) {
      body.append(renderFacetRow("风格", genreFacetItems(genres), state.genre, (id) => {
        updateListParams({ genre: id, albumId: "", mode: "library" });
      }));
    }
    if (albums.length) {
      body.append(renderFacetRow("专辑", albumFacetItems(albums), state.albumId, (id) => {
        updateListParams({ albumId: id, mode: "library" });
      }));
    }
    if (!body.childElementCount) {
      const empty = document.createElement("p");
      empty.className = "music-mobile-library-filter-empty";
      empty.textContent = "暂时没有可用的筛选条件";
      body.append(empty);
    }
    body.addEventListener("scroll", () => {
      state.libraryFilterScrollTop = body.scrollTop;
    }, { passive: true });
    wrap.append(head, body);
    window.requestAnimationFrame(() => {
      body.scrollTop = state.libraryFilterScrollTop;
      back.focus();
    });
    return wrap;
  }

  function openFacetFilters() {
    state.libraryFiltersOpen = true;
    state.libraryFilterScrollTop = 0;
    state.sortSheetOpen = false;
    renderShell();
  }

  function closeFacetFilters() {
    if (!state.libraryFiltersOpen) return;
    const focusIntent = beginMusicControlFocus("filter");
    state.libraryFiltersOpen = false;
    state.libraryFilterScrollTop = 0;
    renderShell();
    restoreLibraryControlFocus(focusIntent);
  }

  function resolveMusicControlFocusTarget(kind) {
    const selectors = {
      sort: ".music-mobile-focused-library-sort",
      "native-sort": "select.music-mobile-sort",
      filter: ".music-mobile-focused-library-filter",
      "search-filter": ".music-mobile-search-filter-menu > summary",
      "search-input": ".music-mobile-search-input",
      "playback-close": ".music-mobile-playback-settings-sheet .music-mobile-playback-settings-close",
      "playback-trigger": ".music-mobile-full-player .music-mobile-full-settings",
      "full-dismiss": ".music-mobile-full-player .music-mobile-full-dismiss",
      "full-queue-close": ".music-mobile-full-player .music-mobile-queue-sheet .music-mobile-sheet-close",
      "full-queue": ".music-mobile-full-player .music-mobile-full-queue",
      "mini-open": ".music-mobile-mini-player .music-mobile-mini-open",
      "mini-queue": ".music-mobile-mini-player .music-mobile-mini-queue"
    };
    return selectors[kind] ? els.viewContent?.querySelector(selectors[kind]) : null;
  }

  function beginMusicControlFocus(kind, origin = null) {
    const focused = document.activeElement;
    const source = origin || (els.viewContent?.contains(focused) ? focused : null)
      || els.viewContent?.querySelector(kind === "filter"
        ? ".music-mobile-library-filter-overlay" : ".music-mobile-library-sort-sheet");
    if (!source || !els.viewContent?.contains(source)) return null;
    const intent = controlFocus.begin(source, kind);
    if (intent) pendingSearchFocus = null;
    return intent;
  }

  function restoreLibraryControlFocus(intent) {
    const generation = musicRenderGeneration;
    controlFocus.bind(intent, () => moduleActive && generation === musicRenderGeneration);
    controlFocus.finish(intent);
  }

  function renderFacetRow(label, items, activeId, onSelect) {
    const row = document.createElement("section");
    row.className = "music-mobile-facet-row";
    row.dataset.facet = label;
    const title = document.createElement("h3");
    title.textContent = label;
    const scroller = document.createElement("div");
    scroller.className = "music-mobile-facet-scroll";
    for (const item of items) {
      const selected = Boolean(activeId) && item.id === activeId;
      const button = document.createElement("button");
      button.type = "button";
      button.className = selected ? "active" : "";
      button.textContent = item.label;
      button.title = item.title || item.label;
      button.setAttribute("aria-pressed", selected ? "true" : "false");
      button.addEventListener("click", () => onSelect(selected ? "" : item.id));
      scroller.append(button);
    }
    row.append(title, scroller);
    return row;
  }

  function artistFacetItems(artists = []) {
    return prioritizedFacetItems(artists, state.artistId, 8).map((artist) => ({
        id: artist.id || "",
        label: artist.name || "未知歌手",
        title: `${artist.name || "未知歌手"} · ${formatNumber(artist.trackCount || 0)} 首`
      }));
  }

  function languageFacetItems(languages = []) {
    const items = languages.map((language) => ({
        id: language.name || language.id || "",
        label: language.name || "其他",
        title: `${language.name || "其他"} · ${formatNumber(language.trackCount || 0)} 首`
      }));
    return prioritizedFacetItems(items, state.language, 8);
  }

  function genreFacetItems(genres = []) {
    return prioritizedFacetItems(genres, state.genre, 8).map((genre) => ({
        id: genre.name || genre.id || "",
        label: genre.name || "未知风格",
        title: `${genre.name || "未知风格"} · ${formatNumber(genre.trackCount || 0)} 首`
      }));
  }

  function albumFacetItems(albums = []) {
    const prioritized = prioritizedFacetItems(albums, state.albumId, 8);
    const titleCounts = new Map();
    for (const album of prioritized) {
      const title = facetAlbumTitle(album);
      titleCounts.set(title, (titleCounts.get(title) || 0) + 1);
    }
    return prioritized.map((album) => {
        const title = facetAlbumTitle(album);
        const artist = String(album.artistName || "").trim();
        const duplicated = (titleCounts.get(title) || 0) > 1;
        return {
          id: album.id || "",
          label: artist && (duplicated || title === "单曲") ? `${artist} · ${title}` : title,
          title: [title, artist, `${formatNumber(album.trackCount || 0)} 首`].filter(Boolean).join(" · ")
        };
      });
  }

  function facetAlbumTitle(album) {
    const title = String(album?.title || "未知专辑").trim();
    return /^_?单曲$/u.test(title) ? "单曲" : title;
  }

  function prioritizedFacetItems(items = [], activeId = "", limit = 18) {
    const clean = (Array.isArray(items) ? items : []).filter((item) => item?.id);
    if (!activeId) return clean.slice(0, limit);
    const selected = clean.find((item) => item.id === activeId);
    const rest = clean.filter((item) => item.id !== activeId).slice(0, Math.max(0, limit - (selected ? 1 : 0)));
    return selected ? [selected, ...rest] : rest;
  }

  function collectionScope() {
    if (state.mode === "history") return "history";
    if (state.mode === "playlist" && state.playlistId) return `playlist:${state.playlistId}`;
    if (state.mode === "smart" && state.smartId) return `smart:${state.smartId}`;
    return "";
  }

  function collectionDataCurrent() {
    return collectionDataOwner?.scope === collectionScope() && collectionDataOwner.sourceUrl === getActiveUrl()
      && isAccountOwnerCurrent(collectionDataOwner.account)
      && (state.mode !== "smart" || collectionDataOwner.query === state.collectionQuery);
  }

  function validateCollectionSearch(data) {
    // Older responses may supply the songs first and the title separately.
    if (state.mode === "playlist" && (!Array.isArray(data?.tracks)
        || (data.playlist != null && data.playlist.id !== state.playlistId))) {
      throw new Error("无法确认当前歌单，请重试");
    }
    if (state.mode === "smart" && state.collectionQuery && data?.smartPlaylist?.id !== state.smartId) {
      throw new Error("无法确认当前智能歌单，请重试");
    }
  }

  function cancelCollectionSearch() {
    if (!collectionSearchRequest) return;
    window.clearTimeout(collectionSearchRequest.timer);
    collectionSearchRequest.controller.abort();
    collectionSearchRequest = null;
  }

  function applyCollectionSearch(value, immediate = false) {
    const scope = collectionScope();
    const owner = mountedMusicShell;
    if (!scope || !ownsMusicShell(owner) || owner.sourceUrl !== getActiveUrl() || !isAccountOwnerCurrent(owner.account)
      || musicRenderGuard?.signal?.aborted || (musicRenderGuard && !musicRenderGuard())) return;
    const query = String(value || "").trim();
    if (query === state.collectionQuery && !collectionSearchError) {
      if (immediate && collectionSearchRequest?.timer) {
        window.clearTimeout(collectionSearchRequest.timer);
        void readCollectionSearch(collectionSearchRequest);
      }
      return;
    }
    cancelCollectionSearch();
    cancelMusicPagination();
    batchQueue.reset();
    collectionSearchError = "";
    state.collectionQuery = query;
    const route = musicRouteParams();
    replaceViewParams?.("music", route, { replaceHistory: true });
    if (ownsMusicShell(owner)) owner.route = JSON.stringify(route);
    if (state.mode === "smart") {
      if (!pendingTrackSelection) state.loading = false;
      const sourceUrl = getActiveUrl();
      const request = { scope, sourceUrl, query, generation: musicRenderGeneration, guard: musicRenderGuard,
        account: captureAccountOwner(sourceUrl), controller: new AbortController(), timer: 0 };
      collectionSearchRequest = request;
      if (immediate) void readCollectionSearch(request);
      else request.timer = window.setTimeout(() => void readCollectionSearch(request), 240);
    }
    refreshCollectionSearchResults();
  }

  async function readCollectionSearch(request) {
    request.timer = 0;
    const isCurrent = () => collectionSearchRequest === request && moduleActive && !request.controller.signal.aborted
      && request.generation === musicRenderGeneration && request.scope === collectionScope()
      && request.sourceUrl === getActiveUrl() && request.query === state.collectionQuery
      && request.guard === musicRenderGuard && !request.guard?.signal?.aborted && (!request.guard || request.guard())
      && isAccountOwnerCurrent(request.account);
    try {
      if (!isCurrent()) return;
      const data = await fetchJson(request.sourceUrl, musicListPath(), { timeoutMs: 18000, signal: request.controller.signal });
      if (!isCurrent()) return;
      validateCollectionSearch(data);
      applyLoadedMusicData(data, { keepQueue: true });
    } catch (error) {
      if (isCurrent()) collectionSearchError = error?.message || "智能歌单搜索失败";
    } finally {
      const refresh = isCurrent();
      if (collectionSearchRequest === request) collectionSearchRequest = null;
      if (refresh) refreshCollectionSearchResults();
    }
  }

  function collectionSearchDisabled() {
    return (state.loading && !pendingTrackSelection)
      || (!collectionDataCurrent() && !collectionSearchRequest && !collectionSearchError);
  }

  function renderCollectionSearch({ status: matchStatus }) {
    const form = document.createElement("form");
    form.className = "music-mobile-collection-search";
    form.setAttribute("role", "search");
    const input = document.createElement("input");
    input.type = "search";
    input.setAttribute("enterkeyhint", "search");
    input.setAttribute("aria-label", state.mode === "history" ? "搜索最近播放" : "搜索当前歌单");
    input.placeholder = state.mode === "history" ? "搜索最近播放" : "搜索歌单中的歌曲";
    input.dataset.scope = collectionScope();
    input.dataset.query = state.collectionQuery;
    input.value = state.collectionQuery;
    input.disabled = collectionSearchDisabled();
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = "清除";
    clear.disabled = input.disabled || !input.value;
    const account = captureAccountOwner(getActiveUrl());
    const ownsInput = () => form.isConnected && ownsMusicShell(mountedMusicShell)
      && mountedMusicShell.shell.contains(form) && input.dataset.scope === collectionScope()
      && mountedMusicShell.sourceUrl === getActiveUrl() && isAccountOwnerCurrent(account);
    let composing = false;
    input.addEventListener("compositionstart", () => { composing = true; });
    input.addEventListener("compositionend", () => {
      composing = false;
      if (ownsInput()) applyCollectionSearch(input.value);
    });
    input.addEventListener("input", event => {
      if (ownsInput() && !composing && !event.isComposing) applyCollectionSearch(input.value);
    });
    clear.addEventListener("click", () => {
      if (!ownsInput()) return;
      input.value = "";
      input.focus();
      applyCollectionSearch("", true);
    });
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (ownsInput() && !composing) applyCollectionSearch(input.value, true);
    });
    const status = document.createElement("small");
    status.setAttribute("role", "status");
    status.textContent = matchStatus;
    form.append(input, clear, status);
    return form;
  }

  function localCollectionPositions(tracks) {
    const needle = normalizeSearchComparison(state.collectionQuery);
    return tracks.flatMap((track, index) => [track.title, track.artist, track.album, track.fileName]
      .some(value => normalizeSearchComparison(value).includes(needle)) ? [index] : []);
  }

  function collectionSearchSnapshot() {
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    const current = !state.collectionQuery || (!collectionSearchRequest && collectionDataCurrent());
    const search = { tracks, current, indices: null, status: "" };
    if (collectionSearchRequest) {
      search.status = "正在搜索歌单";
    } else if (state.collectionQuery && current) {
      if (state.mode === "smart") {
        search.status = `匹配 ${formatNumber(state.data?.total ?? tracks.length)} 首`;
      } else {
        search.indices = localCollectionPositions(tracks);
        search.status = `匹配 ${formatNumber(search.indices.length)} / 共 ${formatNumber(tracks.length)} 首`;
      }
    }
    return search;
  }

  function renderCollectionSearchResults({ tracks, current, indices }) {
    const playlist = state.mode === "playlist";
    let content;
    const failedFirstPage = !state.data && !state.loading && !collectionSearchRequest && !collectionSearchError;
    if (collectionSearchRequest || collectionSearchError || !current || failedFirstPage) {
      content = document.createElement("div");
      content.className = "music-mobile-list";
      const message = messageBox(collectionSearchError || (collectionSearchRequest ? "正在搜索歌单" : state.status || (failedFirstPage ? "音乐库读取失败" : "正在读取音乐库")));
      content.append(message);
      if (collectionSearchError || failedFirstPage) {
        message.className = "message-box error";
        message.setAttribute("role", "alert");
        const retry = document.createElement("button");
        retry.className = "music-mobile-load-more";
        retry.type = "button";
        retry.textContent = failedFirstPage ? "重新加载" : "重试搜索";
        retry.addEventListener("click", () => {
          if (!retry.isConnected) return;
          if (failedFirstPage) {
            showView("music", musicRouteParams(), { skipHistory: true, replaceHistory: true, restoreScrollY: window.scrollY });
            return;
          }
          els.viewContent.querySelector(".music-mobile-collection-search input")?.focus({ preventScroll: true });
          applyCollectionSearch(state.collectionQuery, true);
        });
        content.append(retry);
      }
    } else if (indices) {
      content = renderTrackList({ tracks: indices.map(index => tracks[index]), indices, showLoadMore: false, empty: "没有匹配的歌曲" });
    } else if (state.collectionQuery || state.loading || tracks.length) {
      content = renderTrackList({ showLoadMore: !playlist, empty: state.collectionQuery ? "没有匹配的歌曲" : "" });
    } else content = playlist ? renderPlaylistEmpty() : renderAutoCollectionEmpty();
    content.classList.add("music-mobile-collection-results");
    return content;
  }

  function refreshCollectionSearchResults() {
    const owner = mountedMusicShell;
    if (!ownsMusicShell(owner)) return;
    const form = owner.shell.querySelector(".music-mobile-collection-search");
    const previous = owner.shell.querySelector(".music-mobile-collection-results");
    if (!form || !previous) return;
    const input = form.querySelector("input");
    input.dataset.query = state.collectionQuery;
    input.disabled = collectionSearchDisabled();
    form.querySelector("button").disabled = input.disabled || !state.collectionQuery;
    const search = collectionSearchSnapshot();
    form.querySelector("small").textContent = search.status;
    if (state.mode === "smart" && !collectionSearchRequest && !collectionSearchError && collectionDataCurrent()) {
      owner.shell.querySelector(".music-mobile-auto-hero")?.replaceWith(renderAutoCollectionHero());
      owner.shell.querySelector(".music-mobile-playlist-list-head")?.replaceWith(renderAutoCollectionListHeader());
    }
    previous.replaceWith(renderCollectionSearchResults(search));
    els.viewMeta.textContent = state.status || musicMeta(state.data);
    updatePlaybackUi();
  }

  function refreshPlaylistOrderRows(previousTracks) {
    if (!ownsMusicShell(mountedMusicShell)) return;
    const list = mountedMusicShell.shell.querySelector(".music-mobile-collection-results");
    const mounted = mountedTrackLists.get(list);
    if (!mounted) return;
    const { tracks, indices, current } = collectionSearchSnapshot();
    if (!current) return;
    const visible = indices ? indices.map(index => tracks[index]) : tracks;
    const previous = previousTracks === mounted.tracks ? null : new Set(mounted.tracks);
    const top = list.scrollTop;
    const focused = document.activeElement;
    const offset = list.firstElementChild?.classList.contains("music-mobile-batch-queue") ? 1 : 0;
    // Row handlers and batch selection retain the original track objects.
    // Validate all bindings before moving a row or changing its number.
    if (mounted.tracks.length !== visible.length || list.children.length !== visible.length + offset || visible.some((track, index) => {
      const row = mounted.rows.get(track.id);
      return (previous && !previous.has(track)) || row?.parentElement !== list || row.dataset.trackId !== track.id
        || ((indices || track !== mounted.tracks[index]) && !row.querySelector(".music-mobile-track-index"));
    })) {
      const focus = batchQueue.captureFocus(list);
      const activeRow = focused?.closest(".music-mobile-track");
      const track = activeRow && mounted.tracks.find(item => mounted.rows.get(item.id) === activeRow);
      refreshCollectionSearchResults();
      const next = mountedMusicShell.shell.querySelector(".music-mobile-collection-results");
      if (focus) batchQueue.restoreFocus(els.viewContent, focus);
      else if (track) {
        const row = mountedTrackLists.get(next)?.rows.get(track.id);
        const target = focused === activeRow ? row : [...(row?.querySelectorAll("button") || [])]
          .find(button => button.getAttribute("aria-label") === focused.getAttribute("aria-label"));
        (target || row)?.focus({ preventScroll: true });
      }
      if (next) next.scrollTop = top;
      return;
    }
    // A single forward move should not detach every row it passed.
    const first = visible.findIndex((track, index) => track !== mounted.tracks[index]);
    const reverse = first >= 0 && visible[first] === mounted.tracks[first + 1];
    let cursor = reverse ? null : list.children[offset];
    for (let i = 0; i < visible.length; i++) {
      const position = reverse ? visible.length - 1 - i : i;
      const row = mounted.rows.get(visible[position].id);
      if (reverse ? row.nextElementSibling !== cursor : row !== cursor) {
        if (list.moveBefore) list.moveBefore(row, cursor);
        else list.insertBefore(row, cursor);
      }
      cursor = reverse ? row : row.nextElementSibling;
      const index = indices?.[position] ?? position;
      if (row.dataset.trackIndex !== String(index)) {
        row.dataset.trackIndex = String(index);
        const number = row.querySelector(".music-mobile-track-index");
        if (!number.querySelector(".music-mobile-playing-bars")) number.textContent = String(index + 1).padStart(2, "0");
      }
    }
    mounted.tracks = visible;
    if (document.activeElement === document.body && list.contains(focused)) focused.focus({ preventScroll: true });
    if (list.scrollTop !== top) list.scrollTop = top;
  }

  function renderTrackList(options = {}) {
    playbackRowsGeneration += 1;
    const wrap = document.createElement("div");
    wrap.className = "music-mobile-list";
    // Keep idle library songs selectable while switching filters. They
    // belong to the old queue, never to the pending result or its actions.
    const preview = !state.data && state.loading && !state.current && state.mode === "library" && !state.query
      && state.queue === previewQueue && previewQueue?.length && playbackQueueOwner?.sourceUrl === getActiveUrl()
      && isAccountOwnerCurrent(playbackQueueOwner.account);
    if (preview) wrap.append(messageBox("正在加载，以下为上次浏览的歌曲"));
    const tracks = Array.isArray(options.tracks) ? options.tracks : preview ? previewQueue : state.data?.tracks || [];
    const versionGroups = Array.isArray(options.versionGroups) ? options.versionGroups : null;
    const showLoadMore = options.showLoadMore !== false;
    if (state.loading && !tracks.length) {
      wrap.append(messageBox("正在读取音乐库"));
      return wrap;
    }
    if (!tracks.length) {
      wrap.append(messageBox(options.empty || state.status || focusedLibraryView.emptyMessage()));
      return wrap;
    }
    const batchOwner = options.batchQueue !== false && ownsBatchList(batchListOwner) ? batchListOwner : null;
    if (batchOwner) batchQueue.mount(wrap, batchOwner);
    if (versionGroups) {
      const groups = new Map();
      versionGroups.forEach((group, index) => {
        const entry = renderSearchGroupEntry(group, index);
        groups.set(group.key, entry);
        wrap.append(entry.node);
      });
      if (showLoadMore) mountedSearchTrackLists.set(wrap, { tracks: state.data?.tracks, groups, batchOwner, context: searchRowContext() });
    } else {
      const rows = new Map();
      tracks.forEach((track, index) => {
        const row = renderTrackRow(track, options.indices?.[index] ?? index);
        wrap.append(row);
        rows.set(track.id, row);
      });
      mountedTrackLists.set(wrap, { tracks, rows });
    }
    if (showLoadMore && state.hasMore) {
      wrap.append(renderMusicLoadMore(tracks.length, Boolean(versionGroups)));
    }
    batchQueue.refresh(wrap);
    return wrap;
  }

  function renderMusicLoadMore(trackCount, searchResults = false) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "music-mobile-load-more";
    const countLabel = `${formatNumber(trackCount)} 首`;
    if (searchResults) {
      more.dataset.searchCountLabel = countLabel;
      updateSearchPaginationButton(more);
    } else {
      more.textContent = musicLoadMoreText(state, countLabel);
      more.disabled = state.loadingMore;
    }
    more.addEventListener("click", () => {
      if (searchResults && (!more.isConnected || state.loadingMore)) return;
      loadMoreTracks().catch(() => {});
    });
    return more;
  }

  function updateSearchPaginationButton(button) {
    button.textContent = musicLoadMoreText(state, button.dataset.searchCountLabel);
    button.setAttribute("aria-disabled", String(state.loadingMore));
  }

  function setMusicPaginationLoadingState(loading) {
    if (state.query || state.searchOpen) {
      const owner = mountedMusicShell;
      if (!state.query || state.mode !== "library" || state.searchScope !== "songs" || !ownsMusicShell(owner)) return false;
      const more = owner.shell.querySelector(".music-mobile-search-song-results > .music-mobile-list > button[data-search-count-label]");
      if (!more) return false;
      updateSearchPaginationButton(more);
      return true;
    }
    const collection = state.mode === "artists" ? "artist" : state.mode === "albums" ? "album" : "";
    if (!collection && !["library", "smart"].includes(state.mode)) return false;
    const listSelector = collection ? `.music-mobile-collection-browser > .music-mobile-collection-${collection}-list` : ".music-mobile-list";
    const more = els.viewContent?.querySelector(`.music-mobile-shell > ${listSelector} > .music-mobile-load-more`);
    if (!more) return false;
    const resource = collection ? state.mode : "tracks";
    const unit = collection === "artist" ? "位" : collection === "album" ? "张" : "首";
    more.disabled = loading;
    more.textContent = musicLoadMoreText(state, `${formatNumber(state.data?.[resource]?.length || 0)} ${unit}`);
    return true;
  }

  function appendMusicTrackPage({ mode, sourceData, data, incomingData }) {
    reconcileTrackPreferences();
    if (mode === "library" && state.query && state.searchScope === "songs") {
      const groups = currentSearchVersionGroups(data.tracks, sourceData.tracks);
      return appendSearchTrackPage(sourceData, data, groups);
    }
    if (!["library", "smart"].includes(mode) || state.query || state.searchOpen) return false;
    const list = els.viewContent?.querySelector(".music-mobile-shell > .music-mobile-list");
    const mounted = list && mountedTrackLists.get(list);
    if (!mounted || mounted.tracks !== sourceData.tracks) return false;
    const batchFocus = batchQueue.captureFocus(els.viewContent);
    const fragment = document.createDocumentFragment();
    for (const track of incomingData?.tracks || []) {
      const previous = mounted.rows.get(track.id);
      if (previous) {
        const row = renderTrackRow(track, Number(previous.dataset.trackIndex || 0));
        previous.replaceWith(row);
        mounted.rows.set(track.id, row);
      } else {
        const row = renderTrackRow(track, mounted.rows.size);
        mounted.rows.set(track.id, row);
        fragment.append(row);
      }
    }
    list.querySelector(".music-mobile-load-more")?.remove();
    list.append(fragment);
    mounted.tracks = data.tracks;
    if (state.hasMore) list.append(renderMusicLoadMore(mounted.rows.size));
    batchQueue.refresh(list);
    const total = els.viewContent.querySelector(".music-mobile-focused-library-search small");
    if (total) total.textContent = `${formatNumber(data.total ?? mounted.rows.size)} 首`;
    els.viewMeta.textContent = state.status || musicMeta(data);
    updatePlaybackUi();
    batchQueue.restoreFocus(els.viewContent, batchFocus);
    return true;
  }

  function searchRowContext() {
    // These inputs affect the row labels, highlights and preferred-version actions.
    return [state.query, effectiveSearchQuery(), state.data?.correctedQuery || "", state.data?.searchMode === "phonetic",
      state.versionStrategy, state.rememberVersionChoices, state.versionPreferences];
  }

  function renderSearchGroupEntry(group, index) {
    const multiple = group.tracks.length > 1;
    const node = multiple ? renderSearchTrackVersionGroup(group, index) : renderTrackRow(group.primary, index, { versionGroup: group });
    return {
      node, row: multiple ? node.firstElementChild : node, index, baseTitle: group.baseTitle,
      // Preference reconciliation can update these fields on an existing DTO.
      members: group.tracks.map(track => ({ track, favorite: track.favorite, rating: track.rating }))
    };
  }

  function searchGroupUnchanged(entry, group) {
    return entry && entry.baseTitle === group.baseTitle && entry.members.length === group.tracks.length
      && entry.members.every(({ track, favorite, rating }, index) => track === group.tracks[index]
        && Object.is(favorite, track.favorite) && Object.is(rating, track.rating));
  }

  function appendSearchTrackPage(sourceData, data, groups) {
    const owner = mountedMusicShell;
    if (!ownsMusicShell(owner) || shouldRenderSearchRecovery()) return false;
    const section = owner.shell.querySelector(".music-mobile-search-content-region > .music-mobile-search-song-results");
    const list = section?.querySelector(":scope > .music-mobile-list");
    const mounted = mountedSearchTrackLists.get(list);
    const groupMeta = section?.querySelector(".music-mobile-search-result-group-head > span > small");
    const summaryMeta = owner.shell.querySelector(".music-mobile-search-summary-region .music-mobile-search-results-head > span > small");
    const batchOwner = ownsBatchList(batchListOwner) ? batchListOwner : null;
    if (!mounted || mounted.tracks !== sourceData.tracks || mounted.batchOwner !== batchOwner || !groupMeta || !summaryMeta
      || searchRowContext().some((value, index) => value !== mounted.context[index])) return false;

    if (!groups.length) return false;
    const focus = document.activeElement;
    const batchFocus = batchQueue.captureFocus(list);
    const next = new Map();
    groups.forEach((group, index) => {
      const previous = mounted.groups.get(group.key);
      const entry = searchGroupUnchanged(previous, group) ? previous : renderSearchGroupEntry(group, index);
      if (entry.index !== index) {
        entry.index = index;
        entry.row.dataset.trackIndex = String(index);
        if (!entry.row.classList.contains("playing")) {
          entry.row.querySelector(".music-mobile-track-index").textContent = String(index + 1).padStart(2, "0");
        }
      }
      next.set(group.key, entry);
    });
    for (const [key, entry] of mounted.groups) {
      if (next.get(key) !== entry) entry.node.remove();
    }
    let cursor = list.firstElementChild;
    if (batchOwner) cursor = cursor?.nextElementSibling;
    for (const { node } of next.values()) {
      if (node === cursor) cursor = cursor.nextElementSibling;
      else list.insertBefore(node, cursor);
    }
    const more = list.querySelector(":scope > button[data-search-count-label]");
    if (!state.hasMore) more?.remove();
    else if (more) {
      more.dataset.searchCountLabel = `${formatNumber(groups.length)} 首`;
      updateSearchPaginationButton(more);
    } else list.append(renderMusicLoadMore(groups.length, true));

    mounted.tracks = data.tracks;
    mounted.groups = next;
    groupMeta.textContent = searchVersionGroupMeta(groups, data.tracks.length);
    const meta = musicMeta(data);
    summaryMeta.textContent = meta;
    els.viewTitle.textContent = musicTitle();
    els.viewMeta.textContent = state.status || meta;
    batchQueue.refresh(list);
    playbackRowsGeneration += 1;
    updatePlaybackUi();
    if (list.contains(focus) && document.activeElement !== focus) focus.focus({ preventScroll: true });
    else if (!focus?.isConnected) batchQueue.restoreFocus(list.parentElement, batchFocus);
    return true;
  }

  function renderSearchTrackVersionGroup(group, index) {
    const expanded = state.searchExpandedVersionGroups.has(group.key);
    const section = document.createElement("section");
    section.className = `music-mobile-search-track-version-group${expanded ? " is-expanded" : ""}`;
    section.dataset.trackVersionGroup = group.key;
    section.append(renderTrackRow(group.primary, index, { versionGroup: group, versionExpanded: expanded }));
    if (expanded) section.append(renderSearchVersionChoices(group));
    return section;
  }

  function toggleSearchTrackVersionGroup(group, button) {
    const section = button.closest(".music-mobile-search-track-version-group");
    const owner = mountedMusicShell;
    if (!section || !ownsMusicShell(owner) || !owner.shell.contains(section)) return;
    const expanded = !state.searchExpandedVersionGroups.has(group.key);
    if (expanded) {
      section.append(renderSearchVersionChoices(group));
      state.searchExpandedVersionGroups.add(group.key);
    } else {
      section.querySelector(".music-mobile-search-version-list")?.remove();
      state.searchExpandedVersionGroups.delete(group.key);
    }
    section.classList.toggle("is-expanded", expanded);
    updateSearchVersionToggle(button, group.tracks.length, expanded);
  }

  function updateSearchVersionToggle(button, count, expanded) {
    button.textContent = expanded ? "收起版本" : `${formatNumber(count)} 个版本`;
    button.setAttribute("aria-expanded", String(expanded));
  }

  function renderTrackRow(track, index, options = {}) {
    const versionGroup = options.versionGroup;
    const versionCount = Number(versionGroup?.tracks?.length || 0);
    const preferredVersion = versionCount > 1 ? preferredTrackForVersionGroup(versionGroup, track) : track;
    const isCurrent = state.current?.id === track.id
      || (versionCount > 1 && versionGroup.tracks.some((item) => item.id === state.current?.id));
    const isPlaying = isCurrent && state.playing;
    const row = document.createElement("div");
    row.className = `music-mobile-track${track.coverUrl ? "" : " no-cover"}${isCurrent ? " active" : ""}${isPlaying ? " playing" : ""}`;
    row.dataset.trackId = track.id || "";
    row.dataset.trackIndex = String(index);
    if (isCurrent) row.dataset.current = "true";
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `播放 ${preferredVersion?.title || track.title || "歌曲"}${versionCount > 1 ? `，包含 ${versionCount} 个版本` : Number(track.duplicateCount || 0) > 1 ? `，已合并 ${track.duplicateCount} 个相同文件` : ""}`);
    batchQueue.registerRow(row, preferredVersion, versionGroup ? `group:${versionGroup.key}` : track.id);
    const number = document.createElement("span");
    number.className = "music-mobile-track-index";
    if (isPlaying) {
      number.append(renderPlayingBars());
    } else {
      number.textContent = String(index + 1).padStart(2, "0");
    }
    const cover = renderCover(track, "tiny");
    const text = document.createElement("span");
    text.className = "music-mobile-track-text";
    const titleLine = document.createElement("span");
    titleLine.className = "music-mobile-track-title-line";
    const title = document.createElement("strong");
    appendSearchHighlightedText(title, track.title || "未知歌曲", track, "title");
    titleLine.append(title);
    if (state.query) {
      const reason = document.createElement("em");
      reason.className = "music-mobile-track-match";
      reason.textContent = trackSearchMatchLabel(track, state.query);
      titleLine.append(reason);
    }
    const meta = document.createElement("small");
    const updateMetadata = () => {
      meta.textContent = "";
      [
        { value: track.artist || "未知歌手", highlight: true },
        { value: track.album || "未知专辑", highlight: true },
        { value: ratingLabel(track.rating), highlight: false },
        { value: versionCount > 1 ? [`${formatNumber(versionCount)} 个版本`, versionGroupPreferenceLabel(versionGroup)].filter(Boolean).join(" · ") : Number(track.duplicateCount || 0) > 1 ? `${formatNumber(track.duplicateCount)} 个来源` : "", highlight: false }
      ].filter((item) => item.value).forEach((item, itemIndex) => {
        if (itemIndex) meta.append(document.createTextNode(" · "));
        if (item.highlight) appendSearchHighlightedText(meta, item.value, track, itemIndex === 0 ? "artist" : "album");
        else meta.append(document.createTextNode(item.value));
      });
    };
    updateMetadata();
    bindTrackPreference(track, meta, updateMetadata);
    text.append(titleLine, meta);
    const side = document.createElement("span");
    side.className = "music-mobile-track-side";
    const inlineActions = document.createElement("span");
    inlineActions.className = "music-mobile-track-actions";
    const playNext = iconButton("下", (event) => {
      event.stopPropagation();
      queueTrackNext(track);
    }, false, "track-queue", "下一首播放");
    inlineActions.append(playNext);
    const enqueue = iconButton("+", (event) => {
      event.stopPropagation();
      appendTrackToQueue(track);
    }, false, "track-queue", "加入队列");
    inlineActions.append(enqueue);
    if (state.mode === "playlist" && state.playlistId && state.data?.playlist?.id === state.playlistId) {
      const remove = iconButton("−", (event) => {
        event.stopPropagation();
        if (row.isConnected) removeTrackFromCurrentPlaylist(track.id).catch(() => {});
      }, false, "track-remove", "移出歌单");
      inlineActions.append(remove);
    }
    if (versionCount > 1) {
      const versions = document.createElement("button");
      versions.type = "button";
      versions.className = "music-mobile-search-version-toggle";
      updateSearchVersionToggle(versions, versionCount, Boolean(options.versionExpanded));
      versions.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleSearchTrackVersionGroup(versionGroup, versions);
      });
      inlineActions.append(versions);
    } else {
      const favorite = symbolButton(track.favorite ? "favorite-fill" : "favorite", (event) => {
        event.stopPropagation();
        toggleFavorite(track).catch(() => {});
      }, false, `track-label track-favorite${track.favorite ? " active" : ""}`, track.favorite ? "取消收藏" : "收藏");
      inlineActions.append(favorite);
      bindTrackPreference(track, favorite, () => {
        setMusicSymbol(favorite, track.favorite ? "favorite-fill" : "favorite");
        favorite.classList.toggle("active", Boolean(track.favorite));
        const label = track.favorite ? "取消收藏" : "收藏";
        favorite.setAttribute("aria-label", label);
        favorite.title = label;
      });
    }
    const more = symbolButton("more", (event) => {
      event.stopPropagation();
      openTrackActions(track);
    }, false, "track-label track-more", `更多操作：${track.title || "歌曲"}`);
    inlineActions.append(more);
    const duration = document.createElement("small");
    duration.textContent = formatClock(track.durationMs || 0);
    side.append(inlineActions, duration);
    row.append(number, cover, text, side);
    const play = () => {
      if (versionCount > 1) {
        playSearchTrackVersion(preferredVersion, versionGroup.tracks);
        return;
      }
      playTrackFromList(track.id);
    };
    row.addEventListener("click", (event) => { if (!batchQueue.handleRowClick(row, event)) play(); });
    row.addEventListener("keydown", (event) => {
      if (event.target !== row) return;
      if (row.querySelector(".music-mobile-batch-checkbox")) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      play();
    });
    return row;
  }

  function playTrackFromList(trackId) {
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    let queue;
    if ((state.query || state.collectionQuery) && tracks.some(item => item.id === trackId)) {
      if (state.query && state.mode === "library") queue = preferredSearchQueue(tracks);
      else if (state.collectionQuery && collectionDataCurrent()) queue = tracks.map(item => trackPreferences.clone(item));
    }
    openTrack(trackId, { autoplay: true, fromList: true, queue }).catch(() => {});
  }

  function playSearchResults() {
    const tracks = Array.isArray(state.data?.tracks) ? state.data.tracks : [];
    const queue = preferredSearchQueue(tracks);
    if (!queue.length) return;
    openTrack(queue[0].id, { autoplay: true, queue }).catch(() => {});
  }

  function preferredSearchQueue(tracks = state.data?.tracks, selectedTrack = null) {
    const seen = new Set();
    return currentSearchVersionGroups(tracks)
      .map((group) => group.tracks?.some((track) => track.id === selectedTrack?.id)
        ? selectedTrack
        : preferredTrackForVersionGroup(group, group.primary))
      .filter((track) => track?.id && !seen.has(track.id) && seen.add(track.id))
      .map((track) => trackPreferences.clone(track));
  }

  function renderMiniPlayer() {
    const track = state.current || state.queue[0] || null;
    const player = document.createElement("section");
    player.className = `music-mobile-mini-player${state.current && !audio?.paused ? " is-playing" : ""}`;
    player.dataset.trackKey = miniPlayerTrackKey(track);
    const sourceUrl = getActiveUrl(), accountOwner = captureAccountOwner(sourceUrl);
    const generation = musicRenderGeneration;
    const isCurrentMini = () => moduleActive && !state.fullscreen && player.isConnected
      && els.viewContent.querySelector(".music-mobile-mini-player") === player
      && generation === musicRenderGeneration && sourceUrl === getActiveUrl() && isAccountOwnerCurrent(accountOwner);
    let suppressOpenClick = false;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "music-mobile-mini-open";
    open.disabled = !track;
    open.setAttribute("aria-label", miniPlayerOpenLabel(track));
    open.setAttribute("aria-haspopup", "dialog");
    open.addEventListener("click", event => {
      if (!isCurrentMini() || open.disabled) return;
      if (suppressOpenClick && event.detail !== 0) { suppressOpenClick = false; return; }
      openFullscreen(open);
    });
    open.addEventListener("pointerdown", () => { suppressOpenClick = false; });
    attachMiniPlayerSwipe(open, isCurrentMini,
      () => { suppressOpenClick = true; }, () => { suppressOpenClick = false; });

    open.append(renderCover(track || { title: "音乐" }, "bar"));
    const text = document.createElement("span");
    text.className = "music-mobile-mini-text";
    const title = document.createElement("strong");
    title.textContent = track?.title || (track ? "未知歌曲" : "未播放");
    const meta = document.createElement("small");
    meta.textContent = track ? "打开播放器" : "从列表选择歌曲";
    text.append(title, meta);
    open.append(text);

    const play = symbolButton(state.current && !audio?.paused ? "pause" : "play", () => {
      if (isCurrentMini()) togglePlayback();
    }, !track, "primary", playLabel(Boolean(state.current && !audio?.paused)));
    const next = symbolButton("next", () => {
      if (isCurrentMini()) playAdjacent(1).catch(() => {});
    }, !track, "", "下一首");
    const queue = symbolButton("queue", () => {
      if (isCurrentMini()) openQueueFromMini(queue);
    }, !track, "ghost music-mobile-mini-queue", "播放队列");
    const progress = renderProgress("mini", track, play, isCurrentMini);
    player.append(open, play, next, queue, progress);
    return player;
  }

  function miniPlayerOpenLabel(track) {
    return track ? `打开播放器：${track.title || "未知歌曲"}${track.artist ? `，${track.artist}` : ""}` : "打开播放器：未播放";
  }

  function miniPlayerTrackKey(track) {
    if (!track) return "";
    return JSON.stringify([track.id || "", track.coverUrl || "", track.album || "", track.title || "", track.artist || ""]);
  }

  function updateMountedMiniPlayerTrack(player) {
    if (!player) return;
    const track = state.current || state.queue[0] || null;
    const nextKey = miniPlayerTrackKey(track);
    if (player.dataset.trackKey === nextKey) return;
    const open = player.querySelector(".music-mobile-mini-open");
    if (open) {
      open.disabled = !track;
      open.setAttribute("aria-label", miniPlayerOpenLabel(track));
      open.querySelector(".music-mobile-cover")?.replaceWith(renderCover(track || { title: "音乐" }, "bar"));
    }
    player.dataset.trackKey = nextKey;
    const text = player.querySelector(".music-mobile-mini-text");
    const title = text?.querySelector("strong");
    const meta = text?.querySelector("small");
    if (title) title.textContent = track?.title || (track ? "未知歌曲" : "未播放");
    if (meta) meta.textContent = track ? "打开播放器" : "从列表选择歌曲";
  }

  function attachMiniPlayerSwipe(open, isCurrent, suppressClick, resetClick) {
    let gesture = null;
    const cancel = () => { gesture = null; suppressClick(); };
    open.addEventListener("touchstart", (event) => {
      resetClick();
      gesture = null;
      if (!isCurrent() || open.disabled || event.touches?.length !== 1) { cancel(); return; }
      const touch = event.touches[0];
      if (!Number.isFinite(touch.identifier)) { cancel(); return; }
      gesture = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
    }, { passive: true });
    open.addEventListener("touchmove", event => {
      if (!gesture) return;
      if (!isCurrent() || event.touches?.length !== 1 || event.touches[0].identifier !== gesture.id) cancel();
    }, { passive: true });
    open.addEventListener("touchcancel", cancel, { passive: true });
    open.addEventListener("touchend", (event) => {
      const start = gesture;
      gesture = null;
      if (!start || !isCurrent() || open.disabled) return;
      if (event.touches?.length !== 0) { suppressClick(); return; }
      const changed = Array.from(event.changedTouches || []);
      if (changed.length !== 1 || changed[0].identifier !== start.id) { suppressClick(); return; }
      const touch = changed[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      const horizontal = Math.abs(dx) >= 58 && Math.abs(dx) > Math.abs(dy) * 1.35;
      const upward = dy <= -48 && Math.abs(dy) > Math.abs(dx) * 1.2;
      if (!horizontal && !upward) return;
      suppressClick();
      if (horizontal) {
        playAdjacent(dx < 0 ? 1 : -1).catch(() => {});
        return;
      }
      openFullscreen(open);
    }, { passive: true });
  }

  function cycleRepeatMode() {
    state.repeat = nextRepeat(state.repeat);
    writeRepeatPreference(state.repeat);
    if (state.queue.length > SAVED_QUEUE_LIMIT) rememberPlaybackQueue();
    scheduleGaplessPreload();
    renderShell();
  }

  function renderFullPlayer() {
    const track = state.current || state.queue[0] || null;
    const full = document.createElement("section");
    const panel = normalizeFullPanel(state.fullPanel, track);
    state.fullPanel = panel;
    full.className = `music-mobile-full-player is-${panel}`;
    full.setAttribute("role", "dialog");
    full.setAttribute("aria-modal", "true");
    full.setAttribute("aria-label", "音乐播放");
    full.append(renderFullBackdrop(track));

    const top = document.createElement("div");
    top.className = "music-mobile-full-top";
    const isCurrentFullPlayer = () => moduleActive && state.fullscreen && full.isConnected
      && els.viewContent.querySelector(".music-mobile-full-player") === full;
    const close = symbolButton("chevron-down", () => {
      if (isCurrentFullPlayer()) closeFullscreen();
    }, false, "ghost music-mobile-full-dismiss", "返回列表");
    const topActions = document.createElement("span");
    topActions.className = "music-mobile-full-actions";
    const settings = iconButton("播放设置", () => {
      if (isCurrentFullPlayer()) openPlaybackSettings(settings, track);
    }, !track, "ghost music-mobile-full-settings", "播放设置");
    settings.setAttribute("aria-haspopup", "dialog");
    settings.setAttribute("aria-expanded", state.playbackSheetOpen ? "true" : "false");
    const more = symbolButton("more", () => {
      if (isCurrentFullPlayer()) openTrackActions(track);
    }, !track, "ghost music-mobile-full-more", "更多");
    topActions.append(settings, more);
    top.append(close, topActions);
    attachFullscreenDismissSwipe(top, isCurrentFullPlayer);

    const switcher = renderFullPanelSwitch(track, panel);
    const stage = document.createElement("div");
    stage.className = "music-mobile-full-stage";
    stage.append(panel === "lyrics" ? renderFullLyricsPanel(track) : renderFullCoverPanel(track));
    attachFullPanelSwipe(stage, track);

    const controls = document.createElement("div");
    controls.className = "music-mobile-full-controls";
    const prev = symbolButton("previous", () => playAdjacent(-1).catch(() => {}), !track, "ghost", "上一首");
    const play = symbolButton(track && !audio?.paused ? "pause" : "play", () => togglePlayback(), !track, "primary large", playLabel(Boolean(track && !audio?.paused)));
    const next = symbolButton("next", () => playAdjacent(1).catch(() => {}), !track, "ghost", "下一首");
    const repeat = symbolButton(state.repeat === "one" ? "repeat-one" : "repeat", cycleRepeatMode, false, state.repeat === "none" ? "ghost" : "active", repeatLabel(state.repeat));
    const queue = symbolButton("queue", () => {
      if (state.queueOpen) { closeQueueSheet(queue); return; }
      state.queueOpen = !state.queueOpen;
      state.queueManageOpen = false;
      state.playlistSheetOpen = false;
      state.sleepSheetOpen = false;
      state.playbackSheetOpen = false;
      renderShell();
    }, !state.queue.length, `${state.queueOpen ? "active" : "ghost"} music-mobile-full-queue`, "播放队列");
    controls.append(repeat, prev, play, next, queue);

    const progress = renderProgress("full", track, play);
    full.append(top, switcher, stage, progress, controls);
    const playbackSheet = state.playbackSheetOpen ? renderPlaybackSettingsSheet(track, full) : null;
    if (state.queueOpen || state.playlistSheetOpen || state.sleepSheetOpen || state.playbackSheetOpen) {
      full.append(renderSheetBackdrop(playbackSheet ? playbackSettingsSession : null));
    }
    if (state.queueOpen) {
      full.append(renderQueueSheet());
      scheduleActiveQueueScroll();
    }
    if (state.playlistSheetOpen) full.append(renderPlaylistSheet());
    if (state.sleepSheetOpen) full.append(renderSleepTimerSheet());
    if (playbackSheet) full.append(playbackSheet);
    full.addEventListener("keydown", event => {
      if (event.defaultPrevented || !isCurrentFullPlayer()) return;
      const sheets = full.querySelectorAll(".music-mobile-queue-sheet");
      const scope = sheets[sheets.length - 1] || full;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (scope !== full) closeOpenSheet();
        else closeFullscreen();
      } else if (event.key === "Tab") {
        const controls = Array.from(scope.querySelectorAll("button, select, input, [tabindex]"))
          .filter(node => {
            if (node.disabled || node.hidden || node.tabIndex === -1 || node.closest("[hidden], [inert]")) return false;
            if (node.getClientRects && !node.getClientRects().length) return false;
            const style = window.getComputedStyle?.(node);
            return !style || (style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0");
          });
        const first = controls[0], last = controls[controls.length - 1];
        if (!first) return;
        const focused = document.activeElement;
        if ((event.shiftKey && (focused === first || !scope.contains(focused)))
          || (!event.shiftKey && (focused === last || !scope.contains(focused)))) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    });
    if (hasLyrics()) window.requestAnimationFrame(() => updateLyricHighlight(true));
    return full;
  }

  function renderFullBackdrop(track) {
    const backdrop = document.createElement("div");
    backdrop.className = "music-mobile-full-backdrop";
    backdrop.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.src = coverSource(track);
    img.alt = "";
    img.loading = "eager";
    img.decoding = "async";
    backdrop.append(img);
    return backdrop;
  }

  function renderSheetBackdrop(playbackSession = null) {
    const backdrop = document.createElement("button");
    backdrop.type = "button";
    backdrop.className = "music-mobile-sheet-backdrop";
    backdrop.setAttribute("aria-label", "关闭弹层");
    backdrop.addEventListener("click", () => {
      if (!moduleActive || !backdrop.isConnected
        || els.viewContent.querySelector(".music-mobile-sheet-backdrop") !== backdrop) return;
      if (playbackSession) closePlaybackSettings(playbackSession, backdrop);
      else closeOpenSheet();
    });
    return backdrop;
  }

  function renderFullPanelSwitch(track, activePanel) {
    const switcher = document.createElement("div");
    switcher.className = "music-mobile-full-switch";
    for (const [panel, label] of [
      ["cover", "封面"],
      ["lyrics", "歌词"]
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = panel === activePanel ? "active" : "";
      button.setAttribute("aria-label", `切换到${label}`);
      button.disabled = !track || (panel === "lyrics" && !hasLyrics());
      button.setAttribute("aria-pressed", panel === activePanel ? "true" : "false");
      button.addEventListener("click", () => {
        switchFullPanel(panel);
      });
      switcher.append(button);
    }
    return switcher;
  }

  function attachFullPanelSwipe(stage, track) {
    if (!track) return;
    let startX = 0;
    let startY = 0;
    stage.addEventListener("touchstart", (event) => {
      const touch = event.touches?.[0];
      if (!touch) return;
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });
    stage.addEventListener("touchend", (event) => {
      const touch = event.changedTouches?.[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (Math.abs(dx) < 54 || Math.abs(dx) < Math.abs(dy) * 1.35) return;
      switchFullPanel(dx < 0 ? "lyrics" : "cover");
    }, { passive: true });
  }

  function attachFullscreenDismissSwipe(target, isCurrent = () => true) {
    let startX = 0;
    let startY = 0;
    target.addEventListener("touchstart", (event) => {
      if (!isCurrent()) return;
      const touch = event.touches?.[0];
      if (!touch) return;
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });
    target.addEventListener("touchend", (event) => {
      if (!isCurrent()) return;
      const touch = event.changedTouches?.[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (dy < 70 || Math.abs(dx) > dy * 0.75) return;
      closeFullscreen();
    }, { passive: true });
  }

  function attachSheetDismissSwipe(target, isCurrent = () => true, dismiss = closeOpenSheet) {
    let startX = 0;
    let startY = 0;
    target.addEventListener("touchstart", (event) => {
      if (!isCurrent()) return;
      const touch = event.touches?.[0];
      if (!touch) return;
      startX = touch.clientX;
      startY = touch.clientY;
    }, { passive: true });
    target.addEventListener("touchend", (event) => {
      if (!isCurrent()) return;
      const touch = event.changedTouches?.[0];
      if (!touch) return;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (dy < 58 || Math.abs(dx) > dy * 0.85) return;
      dismiss(target);
    }, { passive: true });
  }

  function renderSheetHandle(isCurrent, dismiss) {
    const handle = document.createElement("div");
    handle.className = "music-mobile-sheet-handle";
    handle.setAttribute("aria-hidden", "true");
    attachSheetDismissSwipe(handle, isCurrent, dismiss);
    return handle;
  }

  function switchFullPanel(panel) {
    const next = normalizeFullPanel(panel, state.current || state.queue[0] || null);
    if (state.fullPanel === next) return;
    state.fullPanel = next;
    if (next === "lyrics") state.lyricFollowPaused = false;
    renderShell();
    if (next === "lyrics") updateLyricHighlight(true);
  }

  function renderFullCoverPanel(track) {
    const coverStage = document.createElement("div");
    coverStage.className = "music-mobile-full-cover-stage";
    coverStage.append(renderCover(track || { title: "音乐" }, "cover"));

    const panel = document.createElement("div");
    panel.className = "music-mobile-full-cover-panel";
    panel.append(coverStage, renderFullTrackInfo(track), renderFullQuickActions(track), renderCoverLyricPeek(track));
    return panel;
  }

  function renderFullTrackInfo(track) {
    const info = document.createElement("div");
    info.className = "music-mobile-full-track-info";
    const title = document.createElement("strong");
    title.textContent = track?.title || "未播放";
    const meta = document.createElement("small");
    meta.textContent = track
      ? [track.artist || "未知歌手", track.album || ""].filter(Boolean).join(" · ")
      : "从列表选择歌曲";
    info.append(title, meta);
    return info;
  }

  function renderFullQuickActions(track) {
    const actions = document.createElement("div");
    actions.className = "music-mobile-full-quick-actions";
    const favorite = fullActionButton(track?.favorite ? "favorite-fill" : "favorite", track?.favorite ? "取消收藏" : "收藏", () => toggleFavorite(track).catch(() => {}), { active: Boolean(track?.favorite), disabled: !track, kind: "favorite" });
    if (track) bindTrackPreference(track, favorite, () => {
      setMusicSymbol(favorite, track.favorite ? "favorite-fill" : "favorite");
      favorite.classList.toggle("active", Boolean(track.favorite));
      favorite.setAttribute("aria-label", track.favorite ? "取消收藏" : "收藏");
      favorite.title = track.favorite ? "取消收藏" : "收藏";
    });
    const addToList = fullActionButton("playlist-add", "加入歌单", () => {
      state.playlistSheetOpen = !state.playlistSheetOpen;
      state.queueOpen = false;
      state.queueManageOpen = false;
      state.sleepSheetOpen = false;
      state.playbackSheetOpen = false;
      renderShell();
    }, { disabled: !track });
    const download = fullActionButton("download", "下载", () => downloadTrack(track), { disabled: !track?.downloadUrl });
    const sleep = fullActionButton("timer", sleepTimerActive() ? sleepTimerText() : "定时关闭", () => {
      state.sleepSheetOpen = !state.sleepSheetOpen;
      state.queueOpen = false;
      state.queueManageOpen = false;
      state.playlistSheetOpen = false;
      state.playbackSheetOpen = false;
      renderShell();
    }, { active: sleepTimerActive(), disabled: !track && !sleepTimerActive() });
    actions.append(favorite, addToList, download, sleep);
    return actions;
  }

  function renderCoverLyricPeek(track) {
    const peek = document.createElement("button");
    peek.type = "button";
    peek.className = "music-mobile-cover-lyric";
    peek.disabled = !track || !hasLyrics();
    peek.setAttribute("aria-label", "打开完整歌词");
    peek.addEventListener("click", () => switchFullPanel("lyrics"));

    const current = document.createElement("strong");
    const next = document.createElement("small");
    const pair = lyricPair(currentLyricIndex);
    current.textContent = pair.current || (track && hasLyrics() ? "歌词准备中" : "暂无歌词");
    next.textContent = pair.next || trackMeta(track || {});
    peek.append(current, next);
    return peek;
  }

  function renderFullLyricsPanel(track) {
    const lyrics = document.createElement("div");
    lyrics.className = "music-mobile-full-lyrics";
    const lines = document.createElement("div");
    lines.className = "music-mobile-full-lyric-lines";
    const source = state.lyrics?.lines || [];
    if (!track || !source.length) {
      const empty = document.createElement("p");
      empty.textContent = track ? "暂无歌词" : "选择歌曲后显示歌词";
      lines.append(empty);
      lyrics.append(lines);
      return lyrics;
    }
    const follow = document.createElement("button");
    follow.type = "button";
    follow.className = `music-mobile-lyric-follow${state.lyricFollowPaused ? " visible" : ""}`;
    follow.tabIndex = state.lyricFollowPaused ? 0 : -1;
    follow.textContent = "回到当前";
    follow.addEventListener("click", () => resumeLyricFollow());
    lines.tabIndex = -1;
    lines.setAttribute("role", "region");
    lines.setAttribute("aria-label", "歌词");
    const page = { lines, source, follow, start: -1, activeRow: null, navigation: null };
    lyricPagesByContainer.set(lines, page);
    const pauseFollow = () => {
      if (page === mountedFullPlayer?.lyricPage) setLyricFollowPaused(true);
    };
    lines.addEventListener("touchstart", pauseFollow, { passive: true });
    lines.addEventListener("wheel", pauseFollow, { passive: true });
    lines.addEventListener("click", event => {
      const row = event.target.closest?.(".music-mobile-lyric-line");
      if (page === mountedFullPlayer?.lyricPage && row?.parentElement === lines) seekToLyric(row.dataset.timeMs);
    });
    if (source.length > LYRIC_PAGE_SIZE) {
      lyrics.classList.add("has-pages");
      lyrics.append(renderLyricPageNavigation(page, pauseFollow));
      lines.addEventListener("focusin", event => {
        if (event.target !== lines) pauseFollow();
      });
    }
    lyrics.append(lines, follow);
    return lyrics;
  }

  function renderLyricPageNavigation(page, pauseFollow) {
    const nav = document.createElement("nav");
    nav.className = "music-mobile-lyric-pages";
    nav.setAttribute("aria-label", "歌词分段");
    const move = (direction, label, offset) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "music-mobile-text-button";
      button.dataset.lyricPage = direction;
      button.textContent = label;
      button.addEventListener("click", () => {
        const start = page.start + offset;
        if (page !== mountedFullPlayer?.lyricPage || start < 0 || start >= page.source.length) return;
        pauseFollow();
        renderLyricPage(page, start);
        markLyricRow(page, currentLyricIndex);
        page.lines.scrollTop = 0;
      });
      return button;
    };
    const previous = move("previous", "上一段", -LYRIC_PAGE_SIZE);
    const next = move("next", "下一段", LYRIC_PAGE_SIZE);
    const position = document.createElement("small");
    position.setAttribute("aria-live", "polite");
    nav.append(previous, position, next);
    page.navigation = { previous, next, position };
    return nav;
  }

  function renderLyricPage(page, index) {
    const start = Math.floor(index / LYRIC_PAGE_SIZE) * LYRIC_PAGE_SIZE;
    if (page.start === start) return false;
    const fragment = document.createDocumentFragment();
    const end = Math.min(page.source.length, start + LYRIC_PAGE_SIZE);
    for (let offset = start; offset < end; offset++) {
      const line = page.source[offset];
      const row = document.createElement("button");
      row.type = "button";
      row.className = "music-mobile-lyric-line";
      row.textContent = line.text || "";
      row.dataset.index = String(offset);
      row.dataset.timeMs = String(line.timeMs || 0);
      fragment.append(row);
    }
    page.lines.replaceChildren(fragment);
    page.activeRow = null;
    page.start = start;
    if (page.navigation) {
      const { previous, next, position } = page.navigation;
      previous.setAttribute("aria-disabled", String(start === 0));
      next.setAttribute("aria-disabled", String(end === page.source.length));
      position.textContent = `第 ${start / LYRIC_PAGE_SIZE + 1} / ${Math.ceil(page.source.length / LYRIC_PAGE_SIZE)} 段`;
    }
    return true;
  }

  function markLyricRow(page, index) {
    const child = page.lines.children[index - page.start];
    const row = child?.dataset.index === String(index) ? child : null;
    if (row !== page.activeRow) {
      page.activeRow?.classList.remove("active");
      row?.classList.add("active");
      page.activeRow = row;
    }
    return row;
  }

  function renderQueueSheet() {
    const sheet = document.createElement("section");
    sheet.className = "music-mobile-queue-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "播放队列");

    const head = document.createElement("div");
    head.className = "music-mobile-queue-head";
    const heading = document.createElement("span");
    heading.className = "music-mobile-queue-heading";
    const title = document.createElement("strong");
    title.textContent = "当前播放";
    const meta = document.createElement("small");
    meta.textContent = `${formatNumber(state.queue.length || 0)} 首`;
    heading.append(title, meta);
    const isCurrent = () => moduleActive && state.fullscreen && state.queueOpen && sheet.isConnected
      && els.viewContent.querySelector(".music-mobile-full-player .music-mobile-queue-sheet") === sheet;
    const dismiss = origin => closeQueueSheet(origin, sheet);
    const close = symbolButton("close", () => dismiss(close), false, "ghost music-mobile-sheet-close", "关闭队列");
    const status = document.createElement("small");
    status.className = "music-mobile-queue-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = state.status;
    status.hidden = !state.status;
    head.append(heading, close, status);
    attachSheetDismissSwipe(head, isCurrent, dismiss);

    const toolbar = document.createElement("div");
    toolbar.className = "music-mobile-queue-toolbar";
    const mode = symbolButton(state.repeat === "one" ? "repeat-one" : "repeat", cycleRepeatMode, false, `music-mobile-queue-mode${state.repeat === "none" ? "" : " active"}`, repeatLabel(state.repeat));
    const modeText = document.createElement("strong");
    modeText.textContent = repeatLabel(state.repeat);
    mode.append(modeText);
    const actions = document.createElement("span");
    actions.className = "music-mobile-queue-head-actions";
    const search = document.createElement("button");
    search.type = "button";
    search.className = "music-mobile-queue-tool music-mobile-queue-search-trigger";
    search.textContent = "搜索";
    search.setAttribute("aria-label", "搜索播放队列");
    search.setAttribute("aria-haspopup", "dialog");
    search.disabled = !state.queue.length;
    const save = symbolButton("playlist-add", () => saveQueueAsPlaylist().catch(() => {}), !state.queue.length, "music-mobile-queue-tool", "存为歌单");
    save.disabled = !state.queue.length;
    const manage = symbolButton(state.queueManageOpen ? "check" : "drag-handle", () => {
      state.queueManageOpen = !state.queueManageOpen;
      renderShell();
    }, state.queue.length <= 1, `music-mobile-queue-tool${state.queueManageOpen ? " active" : ""}`, state.queueManageOpen ? "完成整理" : "整理队列");
    manage.disabled = state.queue.length <= 1;
    const clear = symbolButton("delete", () => clearQueueExceptCurrent(), queueRemovableCount() <= 0, "music-mobile-queue-tool danger", "清空其他歌曲");
    clear.disabled = queueRemovableCount() <= 0;
    actions.append(search, save, manage);
    if (state.queueManageOpen) actions.append(clear);
    toolbar.append(mode, actions);

    const list = document.createElement("div");
    list.className = "music-mobile-queue-list";
    const sourceUrl = getActiveUrl(), accountOwner = captureAccountOwner(sourceUrl), generation = musicRenderGeneration;
    const mounted = mountedQueueList = { list, status, count: meta, search, save, manage, clear, close, queue: state.queue,
      isCurrent: () => isCurrent() && getActiveUrl() === sourceUrl
        && isAccountOwnerCurrent(accountOwner) && musicRenderGeneration === generation };
    search.addEventListener("click", () => {
      if (mounted !== mountedQueueList || !mounted.isCurrent() || search.disabled || accountOwner.owner === "pending") return;
      const current = () => mountedQueueList?.isCurrent() && getActiveUrl() === sourceUrl
        && isAccountOwnerCurrent(accountOwner) && musicRenderGeneration === generation;
      queueSearch = openMusicQueueSearch({
        trigger: () => current() ? (mountedQueueList.search.disabled ? mountedQueueList.close : mountedQueueList.search) : null,
        isCurrent: current,
        readQueue: () => mountedQueueList.queue,
        readCurrentTrackId: () => state.current?.id,
        resolveRow: track => {
          if (!current() || mountedQueueList.queue !== state.queue) return null;
          const index = state.queue.findIndex(item => item.id === track.id);
          const row = mountedQueueList.list.children[index];
          return row?.dataset.trackId === String(track.id) ? row : null;
        },
        locate: row => {
          const list = mountedQueueList.list;
          const top = row.offsetTop - (list.clientHeight - row.clientHeight) / 2;
          list.scrollTo({ top: Math.max(0, top), behavior: "auto" });
          row.focus({ preventScroll: true });
        }
      });
    });
    if (!state.queue.length) {
      list.append(messageBox("队列里还没有歌曲"));
    } else {
      state.queue.forEach((track, index) => list.append(renderQueueItem(track, index)));
    }

    sheet.append(renderSheetHandle(isCurrent, dismiss), head, toolbar, renderPlaylistReceiptPanel(), list);
    return sheet;
  }

  function renderPlaylistSheet() {
    const sheet = document.createElement("section");
    sheet.className = "music-mobile-queue-sheet music-mobile-playlist-sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", "加入歌单");

    const head = document.createElement("div");
    head.className = "music-mobile-queue-head";
    const title = document.createElement("strong");
    title.textContent = "加入歌单";
    const create = document.createElement("button");
    create.type = "button";
    create.className = "music-mobile-text-button";
    create.textContent = "新建";
    create.addEventListener("click", () => createPlaylistFromPrompt({ addCurrent: true }).catch(() => {}));
    const close = iconButton("×", () => {
      state.playlistSheetOpen = false;
      renderShell();
    }, false, "ghost", "关闭");
    head.append(title, create, close);
    attachSheetDismissSwipe(head);

    const list = document.createElement("div");
    list.className = "music-mobile-queue-list";
    const items = Array.isArray(state.playlists) ? state.playlists : [];
    if (!items.length) {
      const empty = document.createElement("button");
      empty.type = "button";
      empty.className = "music-mobile-playlist-choice empty";
      empty.textContent = "新建歌单并加入当前歌曲";
      empty.addEventListener("click", () => createPlaylistFromPrompt({ addCurrent: true }).catch(() => {}));
      list.append(empty);
    } else {
      for (const item of items) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "music-mobile-playlist-choice";
        row.addEventListener("click", () => addCurrentToPlaylist(item.id).catch(() => {}));
        const name = document.createElement("strong");
        name.textContent = item.name || "未命名歌单";
        const meta = document.createElement("small");
        meta.textContent = `${formatNumber(item.trackCount || 0)} 首`;
        row.append(name, meta);
        list.append(row);
      }
    }

    sheet.append(renderSheetHandle(), head, renderPlaylistReceiptPanel(), list);
    return sheet;
  }

  function renderQueueItem(track, index) {
    const active = state.current?.id === track.id;
    const row = document.createElement("div");
    row.className = `music-mobile-queue-item${active ? " active" : ""}`;
    row.dataset.trackId = String(track.id || "");
    const mounted = mountedQueueList;
    const isCurrent = () => {
      const position = state.queue.indexOf(track);
      return mounted === mountedQueueList && mounted?.isCurrent() && mounted.queue === state.queue
        && position >= 0 && mounted.list.children[position] === row && state.queue[position] === track;
    };
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-label", `播放 ${track.title || "歌曲"}`);
    const number = document.createElement("span");
    number.className = "music-mobile-queue-index";
    number.setAttribute("aria-hidden", "true");
    if (active && state.playing) {
      number.append(renderPlayingBars());
    }
    if (active) row.dataset.current = "true";
    const text = document.createElement("span");
    text.className = "music-mobile-queue-text";
    const title = document.createElement("strong");
    title.textContent = track.title || "未知歌曲";
    const meta = document.createElement("small");
    meta.textContent = trackMeta(track);
    text.append(title, meta);
    const duration = document.createElement("small");
    duration.className = "music-mobile-queue-duration";
    duration.textContent = formatClock(track.durationMs || 0);
    const actions = document.createElement("span");
    actions.className = "music-mobile-queue-actions";
    if (state.queueManageOpen) {
      row.classList.add("is-managing");
      const position = queueActionButton("sort", "移动到位置", () => {
        if (!isCurrent() || captureAccountOwner(getActiveUrl()).owner === "pending") return;
        const queue = state.queue, currentId = state.current?.id;
        queuePosition = openMusicQueuePosition({ trigger: position, track, queue, currentId,
          isCurrent: () => isCurrent() && state.queue === queue && state.current?.id === currentId,
          move: offset => {
            if (moveQueueTrack(track.id, offset)) revealQueuePosition(track);
          }
        });
      }, state.queue.length <= 1);
      position.classList.add("music-mobile-queue-position-trigger");
      position.setAttribute("aria-haspopup", "dialog");
      actions.append(
        queueActionButton("arrow-upward", "上移", () => { if (isCurrent()) moveQueueTrack(track.id, -1); }, index <= 0),
        queueActionButton("arrow-downward", "下移", () => { if (isCurrent()) moveQueueTrack(track.id, 1); }, index >= state.queue.length - 1),
        position,
        queueActionButton("close", "移出队列", () => { if (isCurrent()) removeTrackFromQueue(track.id); }, active)
      );
    } else {
      actions.append(queueActionButton("close", "移出队列", () => { if (isCurrent()) removeTrackFromQueue(track.id); }, active));
      const handle = document.createElement("img");
      handle.className = "music-mobile-queue-handle";
      handle.src = "./assets/icons/music-drag-handle.svg?v=20260730-music-palette-ui-42";
      handle.alt = "";
      handle.setAttribute("aria-hidden", "true");
      actions.append(handle);
    }
    row.append(number, text, duration, actions);
    const play = () => {
      if (!isCurrent()) return;
      if (state.current?.id === track.id) {
        state.queueOpen = false;
        state.queueManageOpen = false;
        renderShell();
        return;
      }
      openTrack(track.id, { autoplay: true }).catch(() => {});
    };
    row.addEventListener("click", play);
    row.addEventListener("keydown", (event) => {
      if (event.target !== row) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      play();
    });
    return row;
  }

  function queueActionButton(name, ariaLabel, action, disabled = false) {
    return symbolButton(name, (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.currentTarget.disabled) return;
      action();
    }, disabled, `music-mobile-queue-action${disabled ? " disabled" : ""}`, ariaLabel);
  }

  function renderProgress(kind, track, playButton = null, isCurrent = () => true) {
    const progressWrap = document.createElement("label");
    progressWrap.className = `music-mobile-progress ${kind}`;
    progressWrap.setAttribute("aria-label", "播放进度");
    const current = document.createElement("span");
    current.textContent = "0:00";
    const progress = document.createElement("input");
    progress.type = "range";
    progress.min = "0";
    progress.max = "1000";
    progress.value = "0";
    progress.disabled = !track;
    progress.addEventListener("input", () => {
      if (!isCurrent()) return;
      if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      if (!seekCurrentAudio((Number(progress.value || 0) / 1000) * audio.duration)) return;
      updatePlaybackUi();
      void refreshProgressClock();
    });
    const total = document.createElement("span");
    total.textContent = track ? formatClock(track.durationMs || 0) : "0:00";
    progressWrap.append(current, progress, total);
    bindProgress({ current, progress, total, playButton });
    return progressWrap;
  }

  function renderVolumeControl(track, isCurrent = () => true) {
    const wrap = document.createElement("label");
    wrap.className = "music-mobile-volume";
    wrap.setAttribute("aria-label", "音量");
    const icon = document.createElement("span");
    icon.textContent = state.volume <= 0 ? "静音" : "音量";
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "100";
    slider.value = String(Math.round(state.volume * 100));
    slider.disabled = !track;
    slider.addEventListener("input", () => {
      if (isCurrent()) setVolume(Number(slider.value || 0) / 100);
    });
    const value = document.createElement("em");
    value.textContent = `${Math.round(state.volume * 100)}%`;
    slider.addEventListener("input", () => {
      if (!isCurrent()) return;
      value.textContent = `${Math.round(state.volume * 100)}%`;
      icon.textContent = state.volume <= 0 ? "静音" : "音量";
    });
    wrap.append(icon, slider, value);
    return wrap;
  }

  function playbackSettingsOwnerCurrent(session) {
    return Boolean(session) && moduleActive && state.fullscreen
      && session.generation === musicRenderGeneration && session.hostUrl === getActiveUrl()
      && isAccountOwnerCurrent(session.hostAccount) && isAccountOwnerCurrent(session.playbackAccount)
      && session.playbackUrl === currentPlaybackUrl
      && session.track === (state.current || state.queue[0] || null) && session.track?.id === session.trackId;
  }

  function isMountedPlaybackSettingsSession(session) {
    return Boolean(session) && moduleActive && state.fullscreen
      && playbackSettingsSession === session && state.playbackSheetOpen
      && session.sheet.isConnected && session.full.isConnected
      && els.viewContent.querySelector(".music-mobile-full-player") === session.full
      && els.viewContent.querySelector(".music-mobile-playback-settings-sheet") === session.sheet;
  }

  function isCurrentPlaybackSettingsSession(session) {
    return isMountedPlaybackSettingsSession(session) && playbackSettingsOwnerCurrent(session);
  }

  function finishPlaybackSettingsFocus(intent, session, opening) {
    const full = els.viewContent.querySelector(".music-mobile-full-player");
    const shell = els.viewContent.querySelector(".music-mobile-shell");
    controlFocus.bind(intent, () => playbackSettingsOwnerCurrent(session)
      && state.playbackSheetOpen === opening && full?.isConnected && shell?.isConnected
      && els.viewContent.querySelector(".music-mobile-full-player") === full
      && els.viewContent.querySelector(".music-mobile-shell") === shell
      && (!opening || isCurrentPlaybackSettingsSession(session)));
    controlFocus.finish(intent);
  }

  function openPlaybackSettings(trigger, track) {
    if (!moduleActive || !state.fullscreen || !trigger?.isConnected
      || els.viewContent.querySelector(".music-mobile-full-settings") !== trigger
      || track !== (state.current || state.queue[0] || null)) return;
    const intent = beginMusicControlFocus("playback-close", trigger);
    state.queueOpen = false;
    state.queueManageOpen = false;
    state.playlistSheetOpen = false;
    state.sleepSheetOpen = false;
    state.playbackSheetOpen = true;
    renderShell();
    finishPlaybackSettingsFocus(intent, playbackSettingsSession, true);
  }

  function closePlaybackSettings(session = playbackSettingsSession, origin = null) {
    if (!isMountedPlaybackSettingsSession(session)) return false;
    const focused = document.activeElement;
    const source = origin || (session.sheet.contains(focused) ? focused : session.sheet);
    const intent = beginMusicControlFocus("playback-trigger", source);
    state.playbackSheetOpen = false;
    renderShell();
    finishPlaybackSettingsFocus(intent, session, false);
    return true;
  }

  function renderPlaybackSettingsSheet(track, full) {
    const wrap = document.createElement("section");
    wrap.className = "music-mobile-queue-sheet music-mobile-playback-settings-sheet";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-label", "播放设置");
    wrap.setAttribute("aria-modal", "true");
    const hostUrl = getActiveUrl();
    const session = { sheet: wrap, full, track, trackId: track?.id, hostUrl,
      hostAccount: captureAccountOwner(hostUrl), playbackUrl: currentPlaybackUrl,
      playbackAccount: captureAccountOwner(currentPlaybackUrl || trackPreferences.ownerOf(track)?.sourceUrl || hostUrl),
      generation: musicRenderGeneration };
    playbackSettingsSession = session;
    const isCurrent = () => isCurrentPlaybackSettingsSession(session);
    const isMounted = () => isMountedPlaybackSettingsSession(session);
    const dismiss = origin => closePlaybackSettings(session, origin);
    const head = document.createElement("div");
    head.className = "music-mobile-queue-head music-mobile-playback-settings-head";
    const title = document.createElement("strong");
    title.textContent = "播放设置";
    const close = iconButton("完成", () => dismiss(close), false,
      "ghost music-mobile-playback-settings-close", "关闭播放设置");
    head.append(title, close);
    attachSheetDismissSwipe(head, isMounted, dismiss);
    const body = document.createElement("div");
    body.className = "music-mobile-playback-settings-body";
    const song = document.createElement("p");
    song.className = "music-mobile-playback-settings-track";
    song.textContent = track?.title || "未选择歌曲";
    const shuffle = document.createElement("button");
    shuffle.type = "button";
    shuffle.className = `music-mobile-playback-shuffle${state.shuffle ? " active" : ""}`;
    shuffle.textContent = state.shuffle ? "随机播放 · 已开启" : "随机播放 · 已关闭";
    shuffle.setAttribute("aria-pressed", String(state.shuffle));
    shuffle.addEventListener("click", () => {
      if (!isCurrent()) return;
      state.shuffle = !state.shuffle;
      writeShufflePreference(state.shuffle);
      scheduleGaplessPreload();
      shuffle.classList.toggle("active", state.shuffle);
      shuffle.textContent = state.shuffle ? "随机播放 · 已开启" : "随机播放 · 已关闭";
      shuffle.setAttribute("aria-pressed", String(state.shuffle));
    });
    const rating = document.createElement("div");
    rating.className = "music-mobile-playback-rating";
    const ratingLabel = document.createElement("span");
    ratingLabel.textContent = "歌曲评分";
    const ratingHint = document.createElement("small");
    ratingHint.className = "music-mobile-playback-rating-hint";
    ratingHint.textContent = "再次点击当前评分的星星可清除评分";
    rating.append(ratingLabel, renderRatingControl(track, isCurrent), ratingHint);
    body.append(song, shuffle, rating, renderPlaybackSpeedControl(track, isCurrent), renderVolumeControl(track, isCurrent));
    wrap.append(renderSheetHandle(isMounted, dismiss), head, body);
    wrap.addEventListener("keydown", event => {
      if (!isMounted()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss(document.activeElement);
      } else if (event.key === "Tab") {
        const controls = Array.from(wrap.querySelectorAll("button, select, input, [tabindex]"))
          .filter(node => !node.disabled && !node.hidden && node.tabIndex !== -1
            && !node.closest("[hidden], [inert]"));
        const first = controls[0], last = controls[controls.length - 1];
        if (!first) return;
        const focused = document.activeElement;
        if ((event.shiftKey && (focused === first || !wrap.contains(focused)))
          || (!event.shiftKey && (focused === last || !wrap.contains(focused)))) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    });
    return wrap;
  }

  function renderPlaybackSpeedControl(track, isCurrent = () => true) {
    const wrap = document.createElement("label");
    wrap.className = "music-mobile-volume music-mobile-speed";
    wrap.setAttribute("aria-label", "播放速度");
    const label = document.createElement("span");
    label.textContent = "速度";
    const select = document.createElement("select");
    select.disabled = !track;
    for (const speed of PLAYBACK_SPEED_OPTIONS) {
      const option = document.createElement("option");
      option.value = String(speed);
      option.textContent = playbackSpeedLabel(speed);
      select.append(option);
    }
    select.value = String(normalizePlaybackSpeed(state.playbackSpeed));
    select.addEventListener("change", () => {
      if (isCurrent()) setPlaybackSpeed(Number(select.value || 1));
    });
    const value = document.createElement("em");
    value.textContent = playbackSpeedLabel(state.playbackSpeed);
    select.addEventListener("change", () => {
      if (!isCurrent()) return;
      value.textContent = playbackSpeedLabel(state.playbackSpeed);
    });
    wrap.append(label, select, value);
    return wrap;
  }

  function bindProgress(binding) {
    progressBindings.push(binding);
  }

  function renderPlayingBars() {
    const bars = document.createElement("span");
    bars.className = "music-mobile-playing-bars";
    bars.setAttribute("aria-label", "正在播放");
    for (let index = 0; index < 3; index += 1) {
      bars.append(document.createElement("i"));
    }
    return bars;
  }

  function renderCover(item = {}, size = "") {
    const cover = document.createElement("span");
    cover.className = `music-mobile-cover ${size}`.trim();
    if (!item?.coverUrl) cover.classList.add("is-fallback");
    const img = document.createElement("img");
    img.alt = item.album || item.title || "专辑封面";
    img.loading = ["cover", "detail"].includes(size) ? "eager" : "lazy";
    img.decoding = "async";
    img.src = coverSource(item);
    img.addEventListener("error", () => {
      if (img.src.includes("/assets/music/default-cover-v1.jpg")) return;
      cover.classList.add("is-fallback");
      img.src = DEFAULT_COVER_URL;
    }, { once: true });
    cover.append(img);
    return cover;
  }

  function coverSource(item = {}) {
    return item?.coverUrl ? absoluteUrl(getActiveUrl(), item.coverUrl) : DEFAULT_COVER_URL;
  }

  function iconButton(label, action, disabled = false, kind = "", ariaLabel = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `music-mobile-icon-button${kind ? ` ${kind}` : ""}`;
    button.textContent = label;
    button.disabled = disabled;
    button.setAttribute("aria-label", ariaLabel || label);
    if (ariaLabel) button.title = ariaLabel;
    button.addEventListener("click", action);
    return button;
  }

  function setMusicSymbol(button, name) {
    if (!button) return;
    let symbol = button.querySelector(".music-mobile-symbol");
    if (!symbol) {
      button.textContent = "";
      symbol = document.createElement("img");
      symbol.className = "music-mobile-symbol";
      symbol.alt = "";
      symbol.setAttribute("aria-hidden", "true");
      button.append(symbol);
    }
    symbol.src = `./assets/icons/music-${name}.svg?v=20260730-music-palette-ui-42`;
    button.dataset.musicSymbol = name;
  }

  function symbolButton(name, action, disabled = false, kind = "", ariaLabel = "") {
    const button = iconButton("", action, disabled, kind, ariaLabel);
    setMusicSymbol(button, name);
    return button;
  }

  function fullActionButton(name, label, action, options = {}) {
    const button = symbolButton(name, action, Boolean(options.disabled), "music-mobile-full-action", label);
    if (options.active) button.classList.add("active");
    if (options.kind) button.classList.add(options.kind);
    return button;
  }

  function renderRatingControl(track, isCurrent = () => true) {
    const rating = Math.max(0, Math.min(5, Number(track?.rating || 0)));
    const wrap = document.createElement("div");
    wrap.className = "music-mobile-rating";
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", track ? `评分：${rating || "未评分"}` : "评分");
    const buttons = [];
    for (let value = 1; value <= 5; value += 1) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = value <= rating ? "★" : "☆";
      button.className = value <= rating ? "active" : "";
      button.disabled = !track;
      const nextRating = value === rating ? 0 : value;
      button.setAttribute("aria-label", nextRating ? `设为 ${value} 星` : "清除评分");
      button.setAttribute("aria-pressed", String(value === rating));
      button.addEventListener("click", () => {
        if (!isCurrent()) return;
        setTrackRating(track, value === Number(track?.rating || 0) ? 0 : value).catch(() => {});
      });
      wrap.append(button);
      buttons.push(button);
    }
    if (track) bindTrackPreference(track, wrap, () => {
      const current = Number(track.rating || 0);
      wrap.setAttribute("aria-label", `评分：${current || "未评分"}`);
      buttons.forEach((button, index) => {
        const value = index + 1;
        button.textContent = value <= current ? "★" : "☆";
        button.classList.toggle("active", value <= current);
        button.setAttribute("aria-label", value === current ? "清除评分" : `设为 ${value} 星`);
        button.setAttribute("aria-pressed", String(value === current));
      });
    });
    return wrap;
  }

  function pill(text) {
    const span = document.createElement("span");
    span.className = "music-mobile-pill";
    span.textContent = text;
    return span;
  }

  function appendSearchHighlightedText(target, value, item, field) {
    appendHighlightedText(target, value, effectiveSearchQuery(), item?.searchMatch?.highlights?.[field]);
  }

  function effectiveSearchQuery() {
    return String(state.data?.correctedQuery || state.searchOverview?.correctedQuery || state.query || "").trim();
  }

  function appendHighlightedText(target, value, query, highlightTerms = []) {
    const text = String(value || "");
    const needle = String(query || "").trim();
    const terms = [...new Set([
      ...((Array.isArray(highlightTerms) ? highlightTerms : []).map((item) => String(item || "").trim())),
      needle
    ].filter(Boolean))].sort((left, right) => right.length - left.length);
    if (!terms.length) {
      target.textContent = text;
      return;
    }
    const lower = text.toLocaleLowerCase();
    const ranges = [];
    for (const term of terms) {
      const search = term.toLocaleLowerCase();
      let cursor = 0;
      let index = lower.indexOf(search, cursor);
      while (index >= 0) {
        ranges.push([index, index + term.length]);
        cursor = index + Math.max(1, term.length);
        index = lower.indexOf(search, cursor);
      }
    }
    if (!ranges.length) {
      target.textContent = text;
      return;
    }
    ranges.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
    const merged = [];
    for (const range of ranges) {
      const previous = merged[merged.length - 1];
      if (!previous || range[0] > previous[1]) merged.push([...range]);
      else previous[1] = Math.max(previous[1], range[1]);
    }
    let cursor = 0;
    for (const [start, end] of merged) {
      if (start > cursor) target.append(document.createTextNode(text.slice(cursor, start)));
      const mark = document.createElement("mark");
      mark.textContent = text.slice(start, end);
      target.append(mark);
      cursor = end;
    }
    if (cursor < text.length) target.append(document.createTextNode(text.slice(cursor)));
  }

  function normalizeSearchComparison(value) {
    return String(value || "").normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
  }

  function messageBox(message) {
    const box = document.createElement("div");
    const isError = /失败|超时|错误|不可用|阻止/.test(String(state.status || ""));
    box.className = isError ? "message-box error" : "message-box quiet";
    box.textContent = message;
    return box;
  }

  function openSettings() {
    state.trackActionId = "";
    state.playlistActionTrackId = "";
    state.settingsSection = "";
    state.settingsOpen = true;
    renderShell();
  }

  function closeSettings() {
    if (!state.settingsOpen) return false;
    state.settingsOpen = false;
    state.settingsSection = "";
    renderShell();
    return true;
  }

  function miniFullscreenOwnerCurrent(session) {
    return Boolean(session) && moduleActive && session.generation === musicRenderGeneration
      && session.route === JSON.stringify(musicRouteParams()) && session.sourceUrl === getActiveUrl()
      && isAccountOwnerCurrent(session.accountOwner);
  }

  function beginMiniFullscreen(origin, originKind, targetKind) {
    miniFullscreenSession = null;
    if (!origin?.isConnected || origin.disabled || state.fullscreen) return null;
    const selector = originKind === "queue" ? ".music-mobile-mini-queue" : ".music-mobile-mini-open";
    if (els.viewContent.querySelector(`.music-mobile-mini-player ${selector}`) !== origin) return null;
    const sourceUrl = getActiveUrl();
    const session = { originKind, sourceUrl, accountOwner: captureAccountOwner(sourceUrl),
      generation: musicRenderGeneration, route: JSON.stringify(musicRouteParams()) };
    miniFullscreenSession = session;
    return { session, intent: beginMusicControlFocus(targetKind, origin) };
  }

  function finishMiniFullscreenFocus(intent, session, fullscreen) {
    const shell = els.viewContent.querySelector(".music-mobile-shell");
    const selector = fullscreen ? ".music-mobile-full-player" : ".music-mobile-mini-player";
    const surface = els.viewContent.querySelector(selector);
    const track = state.current || state.queue[0] || null;
    const playbackUrl = currentPlaybackUrl;
    const playbackAccount = captureAccountOwner(playbackUrl || trackPreferences.ownerOf(track)?.sourceUrl || getActiveUrl());
    controlFocus.bind(intent, () => miniFullscreenOwnerCurrent(session)
      && state.fullscreen === fullscreen && track === (state.current || state.queue[0] || null)
      && playbackUrl === currentPlaybackUrl && isAccountOwnerCurrent(playbackAccount)
      && shell?.isConnected && surface?.isConnected
      && els.viewContent.querySelector(".music-mobile-shell") === shell
      && els.viewContent.querySelector(selector) === surface
      && (!fullscreen || (!state.settingsOpen && !state.trackActionId && !state.playlistActionTrackId)));
    controlFocus.finish(intent);
  }

  function openFullscreen(origin = null) {
    const focus = beginMiniFullscreen(origin, "open", "full-dismiss");
    if (origin && !focus) return;
    state.fullPanel = "cover";
    state.lyricFollowPaused = false;
    state.fullscreen = true;
    if (!reuseMountedMusicBackground()) renderShell();
    if (focus) finishMiniFullscreenFocus(focus.intent, focus.session, true);
  }

  function openQueueFromMini(origin = null) {
    const focus = beginMiniFullscreen(origin, "queue", "full-queue-close");
    if (origin && !focus) return;
    state.fullPanel = hasLyrics() ? state.fullPanel : "cover";
    state.lyricFollowPaused = false;
    state.fullscreen = true;
    state.queueOpen = true;
    state.queueManageOpen = false;
    state.playlistSheetOpen = false;
    state.sleepSheetOpen = false;
    state.playbackSheetOpen = false;
    if (!reuseMountedMusicBackground()) renderShell();
    if (focus) finishMiniFullscreenFocus(focus.intent, focus.session, true);
  }

  function closeQueueSheet(origin = null, expectedSheet = null) {
    const sheet = els.viewContent.querySelector(".music-mobile-full-player .music-mobile-queue-sheet");
    if (!moduleActive || !state.fullscreen || !state.queueOpen || !sheet?.isConnected
      || (expectedSheet && expectedSheet !== sheet)) return false;
    closeQueuePosition(false);
    closeQueueSearch(false);
    const session = miniFullscreenSession;
    const focused = document.activeElement;
    const source = origin || (sheet.contains(focused) ? focused : sheet);
    const intent = miniFullscreenOwnerCurrent(session) ? beginMusicControlFocus("full-queue", source) : null;
    state.queueOpen = false;
    state.queueManageOpen = false;
    renderShell();
    if (intent) finishMiniFullscreenFocus(intent, session, true);
    return true;
  }

  function closeQueueSearch(restoreFocus = true) {
    const search = queueSearch;
    queueSearch = null;
    return search?.close(restoreFocus) || false;
  }

  function closeQueuePosition(restoreFocus = true) {
    const position = queuePosition;
    queuePosition = null;
    return position?.close(restoreFocus) || false;
  }

  function revealQueuePosition(track) {
    const mounted = mountedQueueList;
    if (!mounted?.isCurrent() || mounted.queue !== state.queue) return;
    const index = mounted.queue.indexOf(track);
    const row = mounted.list.children[index];
    const trigger = row?.querySelector(".music-mobile-queue-position-trigger");
    if (!trigger || row.dataset.trackId !== String(track.id)) return;
    trigger.focus({ preventScroll: true });
    const listRect = mounted.list.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
    if (rowRect.top < listRect.top) mounted.list.scrollTop += rowRect.top - listRect.top;
    else if (rowRect.bottom > listRect.bottom) mounted.list.scrollTop += rowRect.bottom - listRect.bottom;
  }

  function locateCurrentTrack() {
    if (!state.current) return;
    if (revealCurrentTrack()) return;
    if (state.collectionQuery && state.mode !== "smart" && collectionDataCurrent()
      && state.data?.tracks?.some(track => track.id === state.current.id)) {
      const input = els.viewContent.querySelector(".music-mobile-collection-search input");
      if (input) input.value = "";
      applyCollectionSearch("");
      if (revealCurrentTrack()) return;
    }
    state.pendingCurrentReveal = true;
    updateListParams({
      mode: "library",
      favorite: false,
      query: "",
      smartId: "",
      playlistId: "",
      artistId: "",
      albumId: "",
      genre: ""
    }, { resetSearch: true });
  }

  function revealCurrentTrack() {
    const row = els.viewContent?.querySelector(".music-mobile-list .music-mobile-track.active");
    if (!row) return false;
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.classList.remove("locating");
    window.requestAnimationFrame(() => row.classList.add("locating"));
    window.setTimeout(() => row.classList.remove("locating"), 1400);
    return true;
  }

  function schedulePendingCurrentReveal() {
    state.pendingCurrentReveal = false;
    window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        if (!revealCurrentTrack()) {
          state.status = "当前歌曲不在当前列表";
          els.viewMeta.textContent = state.status;
        }
      });
    }, 520);
  }

  function closeFullscreen() {
    if (closeQueuePosition() || closeQueueSearch()) return true;
    if (state.libraryFiltersOpen) {
      closeFacetFilters();
      return true;
    }
    if (state.sortSheetOpen) {
      closeLibrarySort();
      return true;
    }
    if (closeHistoryActions()) return true;
    if (closePlaylistActions()) return true;
    if (closeTrackActions()) return true;
    if (closeSettings()) return true;
    if (state.sleepSheetOpen) {
      state.sleepSheetOpen = false;
      renderShell();
      return true;
    }
    if (state.playbackSheetOpen) {
      return closePlaybackSettings();
    }
    if (state.playlistSheetOpen) {
      state.playlistSheetOpen = false;
      renderShell();
      return true;
    }
    if (state.queueOpen) {
      return closeQueueSheet();
    }
    if (!state.fullscreen) return false;
    const session = miniFullscreenSession;
    const full = els.viewContent.querySelector(".music-mobile-full-player");
    const focused = document.activeElement;
    const source = full?.contains(focused) ? focused : full;
    const intent = miniFullscreenOwnerCurrent(session)
      ? beginMusicControlFocus(session.originKind === "queue" ? "mini-queue" : "mini-open", source) : null;
    state.fullscreen = false;
    state.queueOpen = false;
    state.queueManageOpen = false;
    state.sleepSheetOpen = false;
    state.playbackSheetOpen = false;
    miniFullscreenSession = null;
    if (!reuseMountedMusicBackground()) renderShell();
    if (intent) finishMiniFullscreenFocus(intent, session, false);
    return true;
  }

  function handleBack() {
    if (closeFullscreen()) return true;
    if (batchQueue.cancel(els.viewContent)) return true;
    if (state.collectionQuery && collectionScope()) {
      const input = els.viewContent.querySelector(".music-mobile-collection-search input");
      if (input) input.value = "";
      applyCollectionSearch("");
      return true;
    }
    if (!state.searchOpen && !state.query) return false;
    closeSearch();
    return true;
  }

  function closeOpenSheet() {
    if (closeQueuePosition() || closeQueueSearch()) return true;
    if (state.playbackSheetOpen) return closePlaybackSettings();
    if (state.queueOpen) return closeQueueSheet();
    if (!state.queueOpen && !state.playlistSheetOpen && !state.sleepSheetOpen && !state.playbackSheetOpen) return false;
    state.queueOpen = false;
    state.queueManageOpen = false;
    state.playlistSheetOpen = false;
    state.sleepSheetOpen = false;
    state.playbackSheetOpen = false;
    renderShell();
    return true;
  }

  function scheduleActiveQueueScroll() {
    window.requestAnimationFrame(() => {
      const active = els.viewContent.querySelector(".music-mobile-queue-sheet .music-mobile-queue-item.active");
      const list = active?.closest(".music-mobile-queue-list");
      if (!active || !list) return;
      const target = Math.max(0, active.offsetTop - (list.clientHeight - active.clientHeight) / 2);
      list.scrollTo({ top: target, behavior: "auto" });
    });
  }

  function togglePlayback() {
    ensureAudio();
    if (!state.current) {
      const first = state.queue[0];
      if (first) openTrack(first.id, { autoplay: true }).catch(() => {});
      return;
    }
    if (audio.paused) playAudio();
    else pauseAudio();
  }

  function playAudio() {
    ensureAudio();
    const playback = attachedAudioPlayback();
    if (!playback) return;
    const target = audio;
    const trackId = state.current?.id;
    const playbackUrl = currentPlaybackUrl;
    const session = playReportSession;
    const selection = openTrackGeneration;
    const isCurrent = () => target === audio && state.current?.id === trackId
      && currentPlaybackUrl === playbackUrl && playReportSession === session
      && openTrackGeneration === selection && attachedAudioPlayback(target) === playback;
    const shouldFade = state.fadeSeconds > 0 && target.paused;
    cancelAudioFade();
    target.volume = shouldFade ? 0 : state.volume;
    target.play().then(() => {
      if (isCurrent() && shouldFade) fadeAudioVolume(target, state.volume, state.fadeSeconds * 1000);
    }).catch((error) => {
      if (!isCurrent()) return;
      target.volume = state.volume;
      state.status = error?.message || "播放被系统阻止";
      renderShell();
    });
  }

  function pauseAudio(options = {}) {
    ensureAudio();
    cancelCrossfade();
    const target = audio;
    if (target.paused) return Promise.resolve();
    const duration = options.immediate ? 0 : state.fadeSeconds * 1000;
    if (duration <= 0) {
      cancelAudioFade();
      target.pause();
      target.volume = state.volume;
      return Promise.resolve();
    }
    return fadeAudioVolume(target, 0, duration).then((completed) => {
      if (!completed || target !== audio) return;
      target.pause();
      target.volume = state.volume;
    });
  }

  function fadeAudioVolume(target, toVolume, durationMs) {
    const token = ++audioFadeToken;
    const from = Number(target.volume || 0);
    const to = Math.max(0, Math.min(1, Number(toVolume || 0)));
    const duration = Math.max(0, Number(durationMs || 0));
    if (!duration || Math.abs(from - to) < 0.001) {
      target.volume = to;
      return Promise.resolve(true);
    }
    const startedAt = window.performance?.now?.() || Date.now();
    return new Promise((resolve) => {
      const step = (timestamp) => {
        if (token !== audioFadeToken || target !== audio) {
          resolve(false);
          return;
        }
        const elapsed = Math.max(0, Number(timestamp || Date.now()) - startedAt);
        const progress = Math.min(1, elapsed / duration);
        target.volume = from + ((to - from) * progress);
        if (progress >= 1) {
          resolve(true);
          return;
        }
        window.requestAnimationFrame(step);
      };
      window.requestAnimationFrame(step);
    });
  }

  function crossfadeAudioPair(outgoing, incoming, durationMs) {
    const token = ++crossfadeToken;
    const fromOutgoing = Math.max(0, Math.min(1, Number(outgoing?.volume || 0)));
    const toIncoming = Math.max(0, Math.min(1, Number(state.volume || 0)));
    const duration = Math.max(0, Number(durationMs || 0));
    if (!outgoing || !incoming || !duration) {
      if (incoming) incoming.volume = toIncoming;
      return Promise.resolve(false);
    }
    crossfadeOutgoingAudio = outgoing;
    incoming.volume = 0;
    document.body.dataset.musicTransition = "crossfade";
    const startedAt = window.performance?.now?.() || Date.now();
    return new Promise((resolve) => {
      const step = (timestamp) => {
        if (token !== crossfadeToken || audio !== incoming) {
          if (document.body.dataset.musicTransition === "crossfade") delete document.body.dataset.musicTransition;
          resolve(false);
          return;
        }
        const elapsed = Math.max(0, Number(timestamp || Date.now()) - startedAt);
        const progress = Math.min(1, elapsed / duration);
        outgoing.volume = fromOutgoing * (1 - progress);
        incoming.volume = toIncoming * progress;
        if (progress >= 1) {
          outgoing.volume = 0;
          incoming.volume = toIncoming;
          if (document.body.dataset.musicTransition === "crossfade") delete document.body.dataset.musicTransition;
          resolve(true);
          return;
        }
        window.requestAnimationFrame(step);
      };
      window.requestAnimationFrame(step);
    });
  }

  function cancelAudioFade() {
    audioFadeToken += 1;
  }

  function cancelCrossfade() {
    crossfadeToken += 1;
    const outgoing = crossfadeOutgoingAudio;
    crossfadeOutgoingAudio = null;
    if (document.body.dataset.musicTransition === "crossfade") delete document.body.dataset.musicTransition;
    retireAudioElement(outgoing);
    if (audio) audio.volume = state.volume;
  }

  function setVolume(value) {
    const next = Math.max(0, Math.min(1, Number(value || 0)));
    state.volume = Number.isFinite(next) ? next : 0.86;
    ensureAudio();
    cancelAudioFade();
    cancelCrossfade();
    audio.volume = state.volume;
    writeVolumePreference(state.volume);
  }

  function setPlaybackSpeed(value) {
    const speed = normalizePlaybackSpeed(value);
    state.playbackSpeed = speed;
    ensureAudio();
    audio.playbackRate = speed;
    if (gaplessPreloadAudio) gaplessPreloadAudio.playbackRate = speed;
    writePlaybackSpeedPreference(speed);
    updatePlaybackUi();
  }

  function setFadeSeconds(value) {
    const seconds = normalizeFadeSeconds(value);
    state.fadeSeconds = seconds;
    writeFadeSecondsPreference(seconds);
  }

  function setPlaybackTransitionMode(mode) {
    const nextMode = ["gapless", "smooth"].includes(String(mode || "")) ? String(mode) : "standard";
    state.gapless = nextMode === "gapless";
    state.crossfadeSeconds = nextMode === "smooth"
      ? (state.crossfadeSeconds > 0 ? state.crossfadeSeconds : 5)
      : 0;
    writeGaplessPreference(state.gapless);
    writeCrossfadeSecondsPreference(state.crossfadeSeconds);
    state.status = nextMode === "gapless"
      ? "已切换为无缝衔接"
      : nextMode === "smooth"
        ? `已切换为 ${state.crossfadeSeconds} 秒柔和衔接`
        : "已切换为标准衔接";
    if (nextMode === "standard") clearGaplessPreload();
    else scheduleGaplessPreload();
    renderShell();
  }

  function setCrossfadeSeconds(value) {
    const seconds = normalizeCrossfadeSeconds(value);
    state.crossfadeSeconds = seconds;
    writeCrossfadeSecondsPreference(seconds);
    if (seconds > 0 && state.gapless) {
      state.gapless = false;
      writeGaplessPreference(false);
    }
    scheduleGaplessPreload();
    renderShell();
  }

  function setGaplessPlayback(enabled) {
    state.gapless = Boolean(enabled);
    writeGaplessPreference(state.gapless);
    if (state.gapless && state.crossfadeSeconds > 0) {
      state.crossfadeSeconds = 0;
      writeCrossfadeSecondsPreference(0);
    }
    if (state.gapless) scheduleGaplessPreload();
    else clearGaplessPreload();
    renderShell();
  }

  function transitionPreloadEnabled() {
    return Boolean((state.gapless || state.crossfadeSeconds > 0) && !state.shuffle && !sleepAfterCurrentTimerActive());
  }

  function scheduleGaplessPreload() {
    const playback = attachedAudioPlayback();
    if (!playback || !transitionPreloadEnabled() || !state.queue.length || gaplessHandoffPending) {
      clearGaplessPreload();
      return;
    }
    const candidate = nextQueueCandidate();
    if (!candidate?.id || !candidate.streamUrl || candidate.id === state.current.id) {
      clearGaplessPreload();
      return;
    }
    const { activeUrl, accountScope } = playback;
    if (gaplessPreloadAudio && gaplessPreloadTrackId === candidate.id
        && gaplessPreloadActiveUrl === activeUrl && isAccountOwnerCurrent(gaplessPreloadAccount)) return;
    clearGaplessPreload();
    if (accountScope.owner === "pending") return;
    gaplessPreloadTrackId = candidate.id;
    gaplessPreloadActiveUrl = activeUrl;
    gaplessPreloadAccount = accountScope;
    gaplessPreloadAudio = new Audio();
    gaplessPreloadAudio.preload = "auto";
    gaplessPreloadAudio.volume = 0;
    gaplessPreloadAudio.playbackRate = state.playbackSpeed;
    const target = gaplessPreloadAudio;
    audioSourceStore.load("gapless", target, absoluteUrl(gaplessPreloadActiveUrl, candidate.streamUrl), {
      guard: () => target === gaplessPreloadAudio && candidate.id === gaplessPreloadTrackId && isAccountOwnerCurrent(accountScope)
    }).catch(() => {
      if (target === gaplessPreloadAudio) clearGaplessPreload();
    });
  }

  function nextQueueCandidate() {
    if (!state.current || state.shuffle) return null;
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const index = queue.findIndex((item) => item.id === state.current.id);
    if (index >= 0) return queue[index + 1] || (state.repeat === "all" ? queue[0] : null);
    return queue.find((item) => item.id === state.nextId) || null;
  }

  function maybePromoteGaplessPreload(target) {
    if (!transitionPreloadEnabled() || target !== audio || target.paused || !Number.isFinite(target.duration)) return false;
    const remaining = target.duration - target.currentTime;
    const handoffThreshold = state.crossfadeSeconds > 0 ? state.crossfadeSeconds : 0.18;
    if (remaining > handoffThreshold || remaining < 0) return false;
    return tryPromoteGaplessPreload({ crossfade: state.crossfadeSeconds > 0 });
  }

  function tryPromoteGaplessPreload(options = {}) {
    if (pendingTrackSelection || !transitionPreloadEnabled() || gaplessHandoffPending || !audio || !gaplessPreloadAudio) return false;
    const candidate = nextQueueCandidate();
    if (!candidate?.id || candidate.id !== gaplessPreloadTrackId) return false;
    if (currentPlaybackUrl && gaplessPreloadActiveUrl !== currentPlaybackUrl) return false;
    if (options.candidateId && candidate.id !== options.candidateId) return false;
    const preloadAccount = gaplessPreloadAccount;
    const outgoingAudioPlayback = attachedAudioPlayback();
    if (!outgoingAudioPlayback || !isAccountOwnerCurrent(preloadAccount)) return false;
    const minimumReadyState = options.force ? 2 : 3;
    if (gaplessPreloadAudio.readyState < minimumReadyState) return false;

    const outgoing = audio;
    const incoming = gaplessPreloadAudio;
    const outgoingPlaybackUrl = currentPlaybackUrl;
    const outgoingProgressSession = progressSession;
    const outgoingClaimRequired = progressClaimRequired;
    const outgoingPlayedReport = playedReport;
    const outgoingPlayReportSession = playReportSession;
    const outgoingReportedTrackId = state.playReportedTrackId;
    currentPlaybackUrl = gaplessPreloadActiveUrl;
    const outgoingTrack = state.current;
    const crossfadeDurationMs = options.crossfade && !options.force
      ? Math.max(0, Number(state.crossfadeSeconds || 0) * 1000)
      : 0;
    gaplessHandoffPending = true;
    gaplessPreloadAudio = null;
    gaplessPreloadTrackId = "";
    gaplessPreloadActiveUrl = "";
    gaplessPreloadAccount = null;
    cancelAudioFade();
    audio = incoming;
    installAudioEvents(incoming);
    incoming.playbackRate = state.playbackSpeed;
    incoming.volume = crossfadeDurationMs > 0 ? 0 : state.volume;
    state.current = trackPreferences.clone(candidate, { positionMs: 0 });
    state.lyrics = { lines: [], raw: "" };
    playReportSession += 1;
    audioPlayback = createAudioPlayback(incoming, candidate.id, currentPlaybackUrl, preloadAccount);
    audioPlayback.source = incoming.src;
    audioPlayback.metadataReady = true;
    cancelProgressClock();
    progressSession = createMusicProgressSession(candidate.id, currentPlaybackUrl, outgoingProgressSession?.startedAt);
    // The inherited server clock fences early positions. A fresh claim supplies
    // the birth time for this new play's receipt, even after a long old track.
    progressClaimRequired = Boolean(outgoingProgressSession);
    playedReport = null;
    state.playReportedTrackId = "";
    state.lyricFollowPaused = false;
    currentLyricIndex = -1;
    syncAdjacentIdsFromQueue(candidate.id);
    mergeTrackIntoQueue(state.current);
    rememberLastTrack(state.current);
    state.status = "";
    state.playing = true;
    renderMusicUiPreservingSearch();
    const handoffSession = playReportSession, handoffUrl = currentPlaybackUrl;
    const handoffSelection = openTrackGeneration;
    const isCurrentHandoff = () => audio === incoming && state.current?.id === candidate.id
      && playReportSession === handoffSession && currentPlaybackUrl === handoffUrl
      && isAccountOwnerCurrent(preloadAccount) && openTrackGeneration === handoffSelection;
    const discardHandoff = () => {
      if (audio !== outgoing) retireAudioElement(outgoing);
      if (audio === incoming && playReportSession === handoffSession && currentPlaybackUrl === handoffUrl) {
        gaplessHandoffPending = false;
        if (!pendingTrackSelection) scheduleGaplessPreload();
      }
    };

    Promise.resolve(incoming.play()).then(async () => {
      if (!isCurrentHandoff()) { discardHandoff(); return; }
      if (crossfadeDurationMs > 0) {
        crossfadeOutgoingAudio = outgoing;
        await crossfadeAudioPair(outgoing, incoming, crossfadeDurationMs);
      }
      if (!isCurrentHandoff()) { discardHandoff(); return; }
      if (crossfadeOutgoingAudio === outgoing) crossfadeOutgoingAudio = null;
      retireAudioElement(outgoing);
      gaplessHandoffPending = false;
      scheduleGaplessPreload();
      hydratePromotedTrack(candidate.id).catch(() => {});
      updatePlaybackUi();
    }).catch(() => {
      if (!isCurrentHandoff()) { discardHandoff(); return; }
      cancelCrossfade();
      audio = outgoing;
      audioPlayback = outgoingAudioPlayback;
      state.current = outgoingTrack;
      currentPlaybackUrl = outgoingPlaybackUrl;
      cancelProgressClock();
      progressSession = outgoingProgressSession;
      progressClaimRequired = outgoingClaimRequired;
      playedReport = outgoingPlayedReport;
      playReportSession = outgoingPlayReportSession;
      state.playReportedTrackId = outgoingReportedTrackId;
      gaplessHandoffPending = false;
      retireAudioElement(incoming);
      openTrack(candidate.id, { autoplay: true }).catch(() => {});
    });
    return true;
  }

  function syncAdjacentIdsFromQueue(trackId) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const index = queue.findIndex((item) => item.id === trackId);
    state.prevId = index > 0 ? queue[index - 1]?.id || "" : (state.repeat === "all" ? queue.at(-1)?.id || "" : "");
    state.nextId = index >= 0 && index < queue.length - 1
      ? queue[index + 1]?.id || ""
      : (state.repeat === "all" ? queue[0]?.id || "" : "");
  }

  async function hydratePromotedTrack(trackId) {
    const id = String(trackId || "").trim();
    if (!id) return;
    const activeUrl = currentPlaybackUrl, session = playReportSession;
    const selection = openTrackGeneration;
    const isCurrent = () => state.current?.id === id && currentPlaybackUrl === activeUrl
      && playReportSession === session && openTrackGeneration === selection;
    try {
      const query = musicListQuery();
      const data = await fetchJson(activeUrl, `/api/music/tracks/${encodeURIComponent(id)}${query ? `?${query}` : ""}`, {
        timeoutMs: 18000
      });
      if (!isCurrent()) return;
      state.current = requireTrackDetail(data, id, activeUrl);
      state.lyrics = data.lyrics || { lines: [], raw: "" };
      state.prevId = data.prevId || state.prevId;
      state.nextId = data.nextId || state.nextId;
      mergeTrackIntoQueue(state.current);
      rememberLastTrack(state.current);
      scheduleGaplessPreload();
      renderMusicUiPreservingSearch();
    } catch {
      if (!isCurrent()) return;
      state.status = "歌曲资料稍后补全，播放未中断";
      renderMusicUiPreservingSearch();
    }
  }

  function playVisibleCollection(shuffle = false) {
    if (collectionSearchRequest || collectionSearchError || (state.collectionQuery && !collectionDataCurrent())) return;
    const tracks = (Array.isArray(state.data?.tracks) ? state.data.tracks : []).filter((track) => track?.id);
    const queue = shuffle ? shuffleTrackQueue(tracks, Math.random, trackPreferences.clone)
      : tracks.map(track => trackPreferences.clone(track));
    if (!queue.length) return;
    // Starting the manual playlist at the current song also confirms its
    // order for editing, even before the same song is opened again.
    if (state.mode === "playlist" && queue[0].id === state.current?.id) {
      replaceListQueue(queue);
      rememberPlaybackQueue();
      openTrack(queue[0].id, { autoplay: true }).catch(() => {});
      return;
    }
    openTrack(queue[0].id, { autoplay: true, fromList: true, queue }).catch(() => {});
  }

  function retireAudioElement(target) {
    if (!target || target === audio) return;
    audioSourceStore.release(target);
  }

  function clearGaplessPreload() {
    audioSourceStore.cancel("gapless");
    const target = gaplessPreloadAudio;
    gaplessPreloadAudio = null;
    gaplessPreloadTrackId = "";
    gaplessPreloadActiveUrl = "";
    gaplessPreloadAccount = null;
    retireAudioElement(target);
  }

  function setSleepTimer(minutes) {
    const normalized = normalizeSleepTimerMinutes(minutes);
    clearSleepTimerHandle();
    if (!normalized) {
      state.sleepMinutes = 0;
      state.sleepUntil = 0;
      state.status = "已关闭睡眠定时";
      scheduleGaplessPreload();
      renderShell();
      return;
    }
    if (normalized === SLEEP_AFTER_CURRENT) {
      if (!state.current) {
        state.status = "请先播放一首歌，再设置播完当前暂停";
        renderShell();
        return;
      }
      state.sleepMinutes = SLEEP_AFTER_CURRENT;
      state.sleepUntil = 0;
      clearGaplessPreload();
      cancelCrossfade();
      state.status = "当前歌曲播完后将暂停播放";
      renderShell();
      return;
    }
    state.sleepMinutes = normalized;
    state.sleepUntil = Date.now() + normalized * 60 * 1000;
    state.status = `将在 ${normalized} 分钟后暂停`;
    scheduleSleepTimer();
    renderShell();
  }

  function scheduleSleepTimer() {
    clearSleepTimerHandle();
    if (sleepAfterCurrentTimerActive()) return;
    const remaining = sleepTimerRemainingMs();
    if (remaining <= 0) {
      expireSleepTimer();
      return;
    }
    sleepTimerTimeout = window.setTimeout(expireSleepTimer, Math.min(remaining, 2147483647));
    sleepTimerInterval = window.setInterval(() => {
      if (!sleepTimerActive()) {
        clearSleepTimerHandle();
        return;
      }
      if (sleepTimerRemainingMs() <= 0) {
        expireSleepTimer();
        return;
      }
      if (state.fullscreen) renderShell();
    }, 30000);
  }

  function clearSleepTimerHandle() {
    if (sleepTimerTimeout) {
      window.clearTimeout(sleepTimerTimeout);
      sleepTimerTimeout = 0;
    }
    if (sleepTimerInterval) {
      window.clearInterval(sleepTimerInterval);
      sleepTimerInterval = 0;
    }
  }

  function expireSleepTimer() {
    const afterCurrent = sleepAfterCurrentTimerActive();
    clearSleepTimerHandle();
    state.sleepMinutes = 0;
    state.sleepUntil = 0;
    clearGaplessPreload();
    ensureAudio();
    if (!audio.paused) pauseAudio();
    state.status = afterCurrent ? "当前歌曲已播完，已暂停播放" : "睡眠定时已暂停播放";
    renderShell();
  }

  function sleepTimerActive() {
    return sleepAfterCurrentTimerActive() || sleepTimerRemainingMs() > 0;
  }

  function sleepAfterCurrentTimerActive() {
    return state.sleepMinutes === SLEEP_AFTER_CURRENT;
  }

  function sleepTimerRemainingMs() {
    return Math.max(0, Number(state.sleepUntil || 0) - Date.now());
  }

  function sleepTimerText() {
    if (sleepAfterCurrentTimerActive()) return "播完当前歌曲";
    const minutes = Math.max(1, Math.ceil(sleepTimerRemainingMs() / 60000));
    if (minutes >= 60) {
      const hours = Math.floor(minutes / 60);
      const rest = minutes % 60;
      return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
    }
    return `${minutes} 分钟`;
  }

  async function restoreLastTrack(renderGuard = null) {
    if (!canRestoreLastTrack()) return;
    const saved = readLastTrackPreference();
    const trackId = String(saved?.trackId || "").trim();
    if (!trackId || saved.activeUrl !== getActiveUrl()) return;
    if (saved.accountOwner && saved.accountOwner !== captureAccountOwner(saved.activeUrl).owner) return;
    const key = `${saved.activeUrl}|${trackId}`;
    if (state.restoreAttemptKey === key) return;
    state.restoreAttemptKey = key;
    if (saved.track?.id === trackId) {
      adoptRestoredTrack(saved.track, saved);
      mergeTrackIntoQueue(saved.track);
    }
    await openTrack(trackId, { autoplay: false, renderGuard });
  }

  async function restorePlaybackQueue(renderGuard = null) {
    if (!state.resumeQueue || state.current || state.loading || ownsBatchPlaybackQueue()) return false;
    if (ownsQueueEdit()) return false;
    const saved = readPlaybackQueuePreference();
    if (!saved || saved.activeUrl !== getActiveUrl()) return false;
    const account = captureAccountOwner(saved.activeUrl);
    if (account.owner === "pending" || (saved.accountOwner && saved.accountOwner !== account.owner)) return false;
    for (const track of Array.isArray(saved.queue) ? saved.queue : []) adoptRestoredTrack(track, saved);
    const queue = (Array.isArray(saved.queue) ? saved.queue : [])
      .map(normalizeQueueTrack)
      .filter(Boolean)
      .slice(0, SAVED_QUEUE_LIMIT);
    const trackId = String(saved.currentTrackId || "").trim();
    if (!queue.length || !trackId || !queue.some((track) => track.id === trackId)) return false;
    // Revisions are process-local. Only a known playlist can regain write access.
    const source = saved.queueSource;
    const key = saved.accountOwner === account.owner && typeof source?.playlistKey === "string" ? source.playlistKey : "";
    playbackQueueOwner = { sourceUrl: saved.activeUrl, account, key, playlist: Boolean(key), batch: source?.batch === true };
    state.queue = queue;
    await openTrack(trackId, { autoplay: false, renderGuard });
    return Boolean(state.current?.id === trackId);
  }

  function canRestoreLastTrack() {
    if (state.current || state.loading || ownsBatchPlaybackQueue() || ownsQueueEdit()) return false;
    if (state.mode !== "library") return false;
    return !state.query && !state.favorite && !state.artistId && !state.albumId && !state.genre && state.sort === DEFAULT_SORT;
  }

  function adoptRestoredTrack(track, record) {
    const scope = captureAccountOwner(record.activeUrl);
    if (record.accountOwner === scope.owner && record.activeUrl === getActiveUrl()) {
      trackPreferences.own(track, trackPreferences.owner(record.activeUrl, scope));
    }
  }

  function rememberLastTrack(track) {
    if (!track?.id) return;
    const owner = trackPreferences.ownerOf(track);
    if (!trackPreferences.current(owner)) return;
    writeLastTrackPreference({
      activeUrl: owner.sourceUrl,
      accountOwner: owner.accountScope.owner,
      accountRevision: owner.accountScope.revision,
      trackId: track.id,
      track: compactTrack(track),
      updatedAt: new Date().toISOString()
    });
    rememberPlaybackQueue();
  }

  function rememberPlaybackQueue() {
    if (!state.resumeQueue || !state.current?.id) return;
    const owner = trackPreferences.ownerOf(state.current);
    const tracks = state.queue || [];
    if (!trackPreferences.current(owner)
      || tracks.some(track => !trackPreferences.sameOwner(trackPreferences.ownerOf(track), owner))) return;
    // Keep both neighbours of the playing song. Only list repeat continues
    // from the real end of a long queue back to its beginning.
    let start = 0;
    if (tracks.length > SAVED_QUEUE_LIMIT) {
      const current = tracks.findIndex(track => track?.id === state.current.id);
      start = Math.max(0, current - Math.floor(SAVED_QUEUE_LIMIT / 2));
      if (state.repeat !== "all") start = Math.min(start, tracks.length - SAVED_QUEUE_LIMIT);
    }
    const end = state.repeat === "all" ? start + tracks.length : tracks.length;
    const queue = [];
    const seen = new Set();
    for (let i = start; i < end && queue.length < SAVED_QUEUE_LIMIT; i++) {
      const track = normalizeQueueTrack(tracks[i % tracks.length]);
      if (!track || seen.has(track.id)) continue;
      seen.add(track.id);
      queue.push(compactTrack(track));
    }
    if (!seen.has(state.current.id)) queue.unshift(compactTrack(state.current));
    const source = playbackQueueOwner;
    // The server puts submitted IDs first. Never give an interior slice
    // or an injected song permission to reorder the full playlist.
    const playlistKey = start === 0 && seen.has(state.current.id) && source?.playlist && !source.mixedLists
      && source.sourceUrl === owner.sourceUrl && isAccountOwnerCurrent(source.account) ? source.key : "";
    writePlaybackQueuePreference({
      activeUrl: owner.sourceUrl,
      accountOwner: owner.accountScope.owner,
      accountRevision: owner.accountScope.revision,
      currentTrackId: state.current.id,
      queueSource: { batch: source?.batch === true, playlistKey },
      queue: queue.slice(0, SAVED_QUEUE_LIMIT),
      updatedAt: new Date().toISOString()
    });
  }

  function seekToLyric(timeMs) {
    if (!state.current) return;
    ensureAudio();
    const nextTime = Math.max(0, Number(timeMs || 0) / 1000);
    if (!Number.isFinite(nextTime)) return;
    setLyricFollowPaused(false);
    if (!seekCurrentAudio(nextTime)) return;
    void refreshProgressClock();
    updatePlaybackUi();
    updateLyricHighlight(true);
    if (audio.paused) playAudio();
  }

  async function playAdjacent(direction, options = {}) {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    if (!state.current && queue[0]) {
      await openTrack(queue[0].id, { autoplay: true });
      return;
    }
    if (!state.current || !queue.length) return;
    if (state.shuffle && queue.length > 1) {
      const candidates = queue.filter((item) => item.id !== state.current.id);
      const target = candidates[Math.floor(Math.random() * candidates.length)];
      if (target) await openTrack(target.id, { autoplay: true });
      return;
    }
    const index = queue.findIndex((item) => item.id === state.current.id);
    if (index >= 0) {
      let nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= queue.length) {
        if (!options.wrap && state.repeat !== "all") return;
        nextIndex = nextIndex < 0 ? queue.length - 1 : 0;
      }
      const target = queue[nextIndex] || queue[0];
      if (target && direction > 0 && tryPromoteGaplessPreload({ force: true, candidateId: target.id })) return;
      if (target) await openTrack(target.id, { autoplay: true });
      return;
    }
    const adjacentId = direction > 0 ? state.nextId : state.prevId;
    if (adjacentId) {
      await openTrack(adjacentId, { autoplay: true });
      return;
    }
  }

  function queueTrackNext(track) {
    const item = normalizeQueueTrack(track);
    if (!item) return;
    const currentId = state.current?.id || "";
    const queue = queueForInsertion(item.id);
    const currentIndex = currentId ? queue.findIndex((entry) => entry.id === currentId) : -1;
    queue.splice(currentIndex >= 0 ? currentIndex + 1 : 0, 0, item);
    state.queue = queue;
    queueEditOwner = captureQueueEdit();
    scheduleGaplessPreload();
    rememberPlaybackQueue();
    state.status = `下一首播放「${item.title || "歌曲"}」`;
    renderShell();
  }

  function appendTrackToQueue(track) {
    const item = normalizeQueueTrack(track);
    if (!item) return;
    const queue = queueForInsertion(item.id);
    queue.push(item);
    state.queue = queue;
    queueEditOwner = captureQueueEdit();
    scheduleGaplessPreload();
    rememberPlaybackQueue();
    state.status = `已加入队列「${item.title || "歌曲"}」`;
    renderShell();
  }

  function batchListKey() {
    return JSON.stringify([state.mode, state.searchScope, musicListPath()]);
  }

  function queueForInsertion(trackId) {
    const previous = state.queue || [];
    const remaining = previous.filter(track => track.id !== trackId);
    if (remaining.length === previous.length) markMixedQueue(trackId);
    return remaining;
  }

  function ownsBatchList(owner) {
    if (!owner || owner !== batchListOwner || !moduleActive || state.loading || (musicRenderGuard && !musicRenderGuard())
      || musicRenderGuard?.signal?.aborted
      || owner.key !== batchListKey() || owner.sourceUrl !== getActiveUrl()
      || owner.account.owner === "pending" || !isAccountOwnerCurrent(owner.account)) return false;
    const current = trackPreferences.ownerOf(state.current);
    return !state.current || Boolean(current && current.sourceUrl === owner.sourceUrl && trackPreferences.current(current));
  }

  function retireBatchList() {
    batchListOwner = null;
    batchQueue.reset();
  }

  async function createPlaylistFromBatch(owner, name, trackIds, idempotencyKey) {
    if (!ownsBatchList(owner)) return null;
    const ownsWrite = () => ownsBatchList(owner);
    const data = await playlistReceipts.create(owner.sourceUrl, { name, trackIds, idempotencyKey }, ownsWrite);
    if (!ownsWrite() || !data) return null;
    void loadPlaylists(() => ownsBatchList(owner));
    return data;
  }

  async function listPlaylistsForBatch(owner) {
    if (!ownsBatchList(owner)) return null;
    const data = await fetchMusicApiJson(owner.sourceUrl, "/api/music/playlists", {
      accountScope: owner.account, signal: musicRenderGuard?.signal, timeoutMs: 12000
    });
    if (!ownsBatchList(owner)) return null;
    if (!Array.isArray(data?.playlists)) throw new Error("未收到歌单列表");
    return data.playlists.filter(playlist => playlist?.id);
  }

  async function addTracksToPlaylistFromBatch(owner, playlistId, trackIds) {
    if (!ownsBatchList(owner)) return null;
    const receipt = await fetchMusicApiJson(owner.sourceUrl,
      `/api/music/playlists/${encodeURIComponent(playlistId)}/tracks?return=receipt`, {
        method: "POST", body: { trackIds }, accountScope: owner.account
      });
    if (!ownsBatchList(owner)) return null;
    const counts = [receipt?.addedCount, receipt?.alreadyPresentCount, receipt?.unavailableCount];
    if (receipt?.ok !== true || counts.some(count => !Number.isSafeInteger(count) || count < 0)
      || counts.reduce((total, count) => total + count, 0) !== trackIds.length) {
      throw new Error("未收到完整的添加结果，请重试");
    }
    void loadPlaylists(() => ownsBatchList(owner));
    return receipt;
  }

  function ownsBatchPlaybackQueue() {
    if (!playbackQueueOwner?.batch) return false;
    if (playbackQueueOwner.sourceUrl === getActiveUrl() && isAccountOwnerCurrent(playbackQueueOwner.account)) return true;
    playbackQueueOwner = null;
    state.queue = [];
    return false;
  }

  function captureQueueEdit() {
    const sourceUrl = getActiveUrl();
    return { sourceUrl, account: captureAccountOwner(sourceUrl), key: batchListKey() };
  }

  function localQueueOwner() {
    const sourceUrl = getActiveUrl();
    return { sourceUrl, account: captureAccountOwner(sourceUrl), key: "", playlist: false };
  }

  function ownsQueueEdit() {
    return Boolean(queueEditOwner) && queueEditOwner.sourceUrl === getActiveUrl() && queueEditOwner.key === batchListKey()
      && isAccountOwnerCurrent(queueEditOwner.account);
  }

  function clearIdlePreview() {
    if (state.current || state.queue !== previewQueue) return;
    state.queue = [];
    playbackQueueOwner = previewQueue = null;
  }

  function replacePreviewQueue(tracks, previous = null) {
    // A continuation may extend the preview, including a selected row whose
    // details were merged into it. Explicit and restored queues can contain
    // exactly the same IDs but have a different source or playback order.
    if (previous && state.queue !== previous
        && (state.queue !== previewQueue || playbackQueueOwner !== batchListOwner)) return;
    // The catalogue may extend or refresh while a user edits playback order.
    if (ownsBatchPlaybackQueue() || ownsQueueEdit()) return;
    // Browsing must not silently change the next song. A loaded manual
    // playlist supplies its own order. List-scoped edits still expire on
    // navigation and the same list can refresh its ordinary preview.
    if (!previous && !queueEditOwner && state.mode !== "playlist" && batchListOwner && state.current
        && (state.queue !== previewQueue || playbackQueueOwner?.key !== batchListOwner.key)
        && playbackQueueOwner?.sourceUrl === batchListOwner.sourceUrl && isAccountOwnerCurrent(playbackQueueOwner.account)
        && state.queue.some(track => track.id === state.current.id)) {
      batchListOwner.deferredPreview = true;
      return;
    }
    queueEditOwner = null;
    previewQueue = tracks;
    replaceListQueue(tracks);
  }

  function replaceListQueue(tracks, owner = batchListOwner || localQueueOwner()) {
    owner.deferredPreview = false;
    playbackQueueOwner = owner;
    state.queue = tracks;
  }

  function appendBatchTracks(tracks) {
    const owner = batchListOwner;
    if (!ownsBatchList(owner)) return null;
    const owned = ownsBatchPlaybackQueue();
    // Before playback, the catalogue is only the default queue. An explicit
    // batch starts a new queue in that case, then owns it across later lists.
    const queue = !owned && !state.current && state.queue === previewQueue ? [] : state.queue.filter(track => {
      const trackOwner = trackPreferences.ownerOf(track);
      return trackOwner?.sourceUrl === owner.sourceUrl && trackPreferences.current(trackOwner);
    });
    const seen = new Set(queue.map(track => track.id));
    if (state.current?.id) seen.add(state.current.id);
    const additions = [];
    let skipped = 0;
    for (const track of tracks) {
      if (seen.has(track.id)) { skipped++; continue; }
      const item = normalizeQueueTrack(track);
      if (!item) continue;
      seen.add(item.id);
      additions.push(item);
    }
    if (!owned && (additions.length || skipped)) {
      const source = queue.length ? playbackQueueOwner || localQueueOwner() : owner;
      playbackQueueOwner = { ...source, batch: true };
      if (!additions.length) rememberPlaybackQueue();
    }
    if (additions.length) {
      markMixedQueue();
      state.queue = [...queue, ...additions];
      scheduleGaplessPreload();
      rememberPlaybackQueue();
      for (const button of els.viewContent.querySelectorAll(".music-mobile-mini-player > button")) {
        button.disabled = false;
        button.classList.remove("disabled");
      }
      updatePlaybackUi();
    }
    return { added: additions.length, skipped };
  }

  function moveQueueTrack(trackId, direction) {
    if (!moduleActive || captureAccountOwner(getActiveUrl()).owner === "pending") return;
    const previousQueue = state.queue || [];
    const queue = [...previousQueue];
    const index = queue.findIndex((item) => item.id === trackId);
    const nextIndex = index + direction;
    if (index < 0 || !Number.isInteger(nextIndex) || nextIndex === index || nextIndex < 0 || nextIndex >= queue.length) return false;
    const [item] = queue.splice(index, 1);
    queue.splice(nextIndex, 0, item);
    const previousEdit = queueEditOwner;
    state.queue = queue;
    queueEditOwner = captureQueueEdit();
    scheduleGaplessPreload();
    rememberPlaybackQueue();
    state.status = `已调整「${item.title || "歌曲"}」顺序`;
    if (!replaceMountedQueueOrder(previousQueue, { fromIndex: index, toIndex: nextIndex })) renderShell();
    refreshQueueOrderStatus();
    const request = captureQueueOrder(queue, previousQueue);
    persistPlaylistQueueOrder(request).catch((error) => {
      if (!request.isCurrent()) return;
      state.queue = request.rollbackQueue;
      queueEditOwner = previousEdit;
      scheduleGaplessPreload();
      rememberPlaybackQueue();
      state.status = error?.message || "歌单顺序保存失败";
      if ((state.queueOpen || !state.current) && !replaceMountedQueueOrder(queue)) renderShell();
      applyConfirmedPlaylistOrder(request.confirmedPlaylist);
    });
    return true;
  }

  function replaceMountedQueueOrder(previousQueue, move = null) {
    const mounted = mountedQueueList, queue = state.queue;
    if (!mounted?.isCurrent() || mounted.queue !== previousQueue
      || previousQueue.length !== queue.length || mounted.list.children.length !== queue.length) return false;
    if (!state.current && previousQueue[0] !== queue[0]) return false;
    if (move) return moveMountedQueueRow(mounted, previousQueue, move);
    const indices = queue.flatMap((track, index) => track !== previousQueue[index] ? [index] : []);
    for (const index of indices) {
      const row = mounted.list.children[index];
      if (!row?.classList.contains("music-mobile-queue-item") || row.dataset.trackId !== String(previousQueue[index]?.id || "")) return false;
    }
    const focused = document.activeElement;
    const focusedRow = indices.map(index => mounted.list.children[index]).find(row => row.contains(focused));
    const focusId = focusedRow?.dataset.trackId;
    const action = focused?.classList.contains("music-mobile-queue-action") ? focused.getAttribute("aria-label") : "";
    const top = mounted.list.scrollTop;
    let targetRow = null;
    mounted.queue = queue;
    for (const index of indices) {
      const row = renderQueueItem(queue[index], index);
      mounted.list.children[index].replaceWith(row);
      if (row.dataset.trackId === focusId) targetRow = row;
    }
    if (targetRow) focusQueueOrderControl(targetRow, action);
    mounted.list.scrollTop = top;
    queueSearch?.refresh();
    return true;
  }

  function focusQueueOrderControl(row, action) {
    const requested = action ? row.querySelector(`[aria-label="${action}"]`) : null;
    const fallback = action ? row.querySelector(action === "上移" ? '[aria-label="下移"]' : '[aria-label="上移"]') : null;
    (requested && !requested.disabled ? requested : fallback && !fallback.disabled ? fallback : row).focus({ preventScroll: true });
  }

  function moveMountedQueueRow(mounted, previousQueue, { fromIndex, toIndex }) {
    const list = mounted.list, queue = state.queue;
    const row = list.children[fromIndex], destination = list.children[toIndex];
    if (!row?.classList.contains("music-mobile-queue-item") || !destination?.classList.contains("music-mobile-queue-item")
      || row === destination || queue[toIndex] !== previousQueue[fromIndex]
      || row.dataset.trackId !== String(previousQueue[fromIndex]?.id)
      || destination.dataset.trackId !== String(previousQueue[toIndex]?.id)) return false;
    const previousEdges = [list.firstElementChild, list.lastElementChild];
    const top = list.scrollTop;
    const focused = document.activeElement;
    const focusedRow = focused?.closest(".music-mobile-queue-item");
    const wasEnabled = !focused?.disabled;
    mounted.queue = queue;
    list.insertBefore(row, fromIndex < toIndex ? destination.nextElementSibling : destination);
    refreshQueueMovementButtons(list, queue.length, previousEdges);
    if (focusedRow?.parentElement === list && (focusedRow === row || (wasEnabled && focused.disabled))
      && (document.activeElement === focused || document.activeElement === document.body)) {
      if (focused.disabled) focusQueueOrderControl(focusedRow, focused.getAttribute("aria-label"));
      else if (document.activeElement !== focused) focused.focus({ preventScroll: true });
    }
    list.scrollTop = top;
    queueSearch?.refresh();
    return true;
  }

  function refreshQueueMovementButtons(list, count, previousEdges = []) {
    if (!count) return;
    const first = list.firstElementChild, last = list.lastElementChild;
    for (const row of new Set([first, last, ...previousEdges])) {
      for (const [label, disabled] of [["上移", row === first], ["下移", row === last], ["移动到位置", count <= 1]]) {
        const button = row.querySelector(`[aria-label="${label}"]`);
        if (button) { button.disabled = disabled; button.classList.toggle("disabled", disabled); }
      }
    }
  }

  function refreshQueueOrderStatus({ playlistChanged = false } = {}) {
    if (els.viewMeta) els.viewMeta.textContent = state.status || musicMeta(state.data);
    if (els.viewTitle) els.viewTitle.textContent = musicTitle();
    const mounted = mountedQueueList;
    if (mounted?.isCurrent()) {
      mounted.status.textContent = state.status;
      mounted.status.hidden = !state.status;
    }
    if (playlistChanged) {
      const identity = els.viewContent?.querySelector(".music-mobile-playlist-hero .music-mobile-playlist-identity");
      const playlist = selectedPlaylist() || state.playlist || {};
      if (identity) {
        identity.querySelector("strong").textContent = playlist.name || "未命名歌单";
        identity.querySelector("small").textContent = `我的歌单 · ${formatNumber(playlist.trackCount ?? state.data?.tracks?.length ?? 0)} 首本地歌曲`;
        identity.querySelector("em").textContent = playlist.description || "把喜欢的歌收在一起";
      }
    }
  }

  function removeTrackFromQueue(trackId) {
    if (!moduleActive || captureAccountOwner(getActiveUrl()).owner === "pending" || !trackId || state.current?.id === trackId) return;
    const queue = state.queue || [];
    const index = queue.findIndex((item) => item.id === trackId);
    if (index < 0) return;
    const removed = queue[index];
    state.queue = queue.filter((item) => item.id !== trackId);
    if (!state.queue.length) playbackQueueOwner = null;
    queueEditOwner = captureQueueEdit();
    scheduleGaplessPreload();
    rememberPlaybackQueue();
    state.status = removed ? `已移出队列「${removed.title || "歌曲"}」` : "已更新队列";
    if (!removeMountedQueueTrack(queue, index)) renderShell();
    refreshQueueOrderStatus();
  }

  function removeMountedQueueTrack(previousQueue, index) {
    const mounted = mountedQueueList, queue = state.queue;
    // Without a selected song the player previews queue[0]. A changed preview
    // needs the existing full render to rebind its track-specific actions.
    if (!mounted?.isCurrent() || mounted.queue !== previousQueue || (!state.current && index === 0)
      || queue.length !== previousQueue.length - 1 || mounted.list.children.length !== previousQueue.length) return false;
    const removed = mounted.list.children[index], focused = document.activeElement;
    if (!removed?.classList.contains("music-mobile-queue-item") || removed.dataset.trackId !== String(previousQueue[index]?.id || "")) return false;
    const restoreFocus = removed.contains(focused);
    const action = focused?.classList.contains("music-mobile-queue-action") ? focused.getAttribute("aria-label") : "";
    const top = mounted.list.scrollTop;
    removed.remove();
    mounted.queue = queue;
    if (!queue.length) mounted.list.append(messageBox("队列里还没有歌曲"));
    refreshQueueMovementButtons(mounted.list, queue.length);
    mounted.count.textContent = `${formatNumber(queue.length)} 首`;
    mounted.search.disabled = !queue.length;
    mounted.save.disabled = !queue.length;
    mounted.manage.disabled = queue.length <= 1;
    mounted.clear.disabled = queueRemovableCount() <= 0;
    const toggle = els.viewContent?.querySelector(".music-mobile-full-queue");
    if (toggle) toggle.disabled = !queue.length;
    if (restoreFocus) {
      const row = mounted.list.children[Math.min(index, queue.length - 1)];
      const requested = action ? row?.querySelector(`[aria-label="${action}"]`) : null;
      const fallback = action ? [...(row?.querySelectorAll(".music-mobile-queue-action") || [])].find(button => !button.disabled) : null;
      (requested && !requested.disabled ? requested : fallback || row || mounted.close).focus({ preventScroll: true });
    }
    mounted.list.scrollTop = top;
    queueSearch?.refresh();
    return true;
  }

  function clearQueueExceptCurrent() {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    const queued = state.current && queue.find(item => item.id === state.current.id);
    const keep = queued || state.current;
    const removable = queueRemovableCount();
    if (removable <= 0) return;
    const ok = window.confirm(`清空队列中的其他 ${formatNumber(removable)} 首歌曲？`);
    if (!ok) return;
    state.queue = keep ? [keep] : [];
    queueEditOwner = captureQueueEdit();
    // Clearing releases the batch, but the surviving song keeps its origin.
    const source = queued && playbackQueueOwner;
    playbackQueueOwner = keep ? { ...(source || localQueueOwner()), batch: false } : null;
    scheduleGaplessPreload();
    rememberPlaybackQueue();
    state.status = keep ? "已清空其他队列歌曲" : "已清空播放队列";
    renderShell();
  }

  function queueRemovableCount() {
    const queue = Array.isArray(state.queue) ? state.queue : [];
    if (!state.current) return queue.length;
    return queue.filter((item) => item.id !== state.current.id).length;
  }

  function queueTrackIds() {
    return uniqueTrackIds(state.queue || []);
  }

  function captureQueueOrder(queue, rollbackQueue) {
    const sourceUrl = getActiveUrl(), accountOwner = captureAccountOwner(sourceUrl);
    const generation = musicRenderGeneration, mutation = playlistMutationGeneration;
    const selection = openTrackGeneration, session = playReportSession;
    const list = state.data, playlist = list?.playlist;
    // Local filtering changes the URL but keeps the same complete playlist.
    const routeKey = () => JSON.stringify({ ...musicRouteParams(), query: state.query || undefined });
    const route = routeKey();
    return { queue, rollbackQueue, sourceUrl, accountOwner, list, playlist,
      canSend: () => moduleActive && getActiveUrl() === sourceUrl
        && musicRenderGeneration === generation && isAccountOwnerCurrent(accountOwner),
      isCurrent: () => moduleActive && state.queue === queue && getActiveUrl() === sourceUrl
        && isAccountOwnerCurrent(accountOwner) && musicRenderGeneration === generation
        && playlistMutationGeneration === mutation && openTrackGeneration === selection
        && playReportSession === session && state.data === list && list?.playlist === playlist && routeKey() === route };
  }

  function restoreQueueOrder(confirmed, members) {
    const current = new Map(members.map(track => [track.id, track]));
    const known = new Set(confirmed.map(track => track.id));
    const ordered = confirmed.filter(track => current.has(track.id)).map(track => current.get(track.id));
    let index = 0;
    // Restore ordering only: retain current track objects and new members' slots.
    return members.map(track => known.has(track.id) ? ordered[index++] : track);
  }

  function confirmedPlaylistOrder(data, playlistId, request) {
    if (data?.playlist?.id !== playlistId) return null;
    // Servers predating return=receipt still send full detail or just a summary.
    let ids = null;
    if (!data.hasMore && Array.isArray(data.tracks) && (data.total == null || data.total === data.tracks.length)) {
      ids = data.tracks.map(track => track?.id);
    } else if (!data.hasMore && Array.isArray(data.trackIds) && data.total === data.trackIds.length
      && data.playlist.trackCount === data.total) {
      ids = data.trackIds;
    }
    return { list: request.list, previous: request.playlist, playlist: data.playlist, ids };
  }

  function orderedPlaylistRows(rows, ids) {
    if (!Array.isArray(rows) || rows.length !== ids.length) return null;
    const byId = new Map();
    for (const track of rows) {
      if (!track?.id) return null;
      byId.set(track.id, track);
    }
    const ordered = [];
    for (const id of ids) {
      const track = byId.get(id);
      if (!track) return null;
      ordered.push(track);
      byId.delete(id);
    }
    return rows.every((track, index) => track === ordered[index]) ? rows : ordered;
  }

  function applyConfirmedPlaylistOrder(receipt) {
    const { list, playlist, previous, ids } = receipt || {};
    if (!playlist || playlist.id !== state.playlistId || previous?.id !== playlist.id
      || list !== state.data || list.playlist !== previous) return refreshQueueOrderStatus();
    // An edited playback queue can omit songs or contain unrelated ones.
    // Reorder only matching complete rows, preserving their preference owners.
    if (ids && !list.hasMore && !state.hasMore && (list.total == null || list.total === ids.length)
      && (list.rawLoaded == null || list.rawLoaded === ids.length)) {
      const tracks = orderedPlaylistRows(list.tracks, ids);
      const raw = list.rawTracks === list.tracks ? tracks : list.rawTracks && orderedPlaylistRows(list.rawTracks, ids);
      if (tracks && (!list.rawTracks || raw)) {
        const previousTracks = list.tracks;
        list.tracks = tracks;
        if (raw) list.rawTracks = raw;
        if (previousTracks !== tracks) refreshPlaylistOrderRows(previousTracks);
      }
    }
    state.playlist = list.playlist = playlist;
    if (playlist.updatedAt) publishPlaylistReceipts([playlist]);
    refreshQueueOrderStatus({ playlistChanged: true });
  }

  function writePlaylistQueueOrder(playlistId, trackIds, request) {
    const { sourceUrl, accountOwner } = request;
    const key = JSON.stringify([sourceUrl, accountOwner.owner, accountOwner.revision, playlistId]);
    let writes = playlistOrderWrites.get(key);
    if (!writes) {
      if (playlistOrderWrites.size >= 8) return Promise.reject(new Error("歌单排序保存繁忙，请稍后重试"));
      writes = { active: null, pending: null, confirmed: request.rollbackQueue };
      playlistOrderWrites.set(key, writes);
    }
    return new Promise((resolve, reject) => {
      const job = { request, trackIds, resolve, reject };
      if (writes.active) {
        // A full order supersedes earlier unsent adjustments, never an accepted PUT.
        writes.pending?.resolve(null);
        writes.pending = job;
      } else void send(job);
    });

    async function send(job) {
      writes.active = job;
      try {
        if (!job.request.canSend()) throw new Error("页面或账号已切换，请重新操作");
        const data = await fetchJson(sourceUrl, `/api/music/playlists/${encodeURIComponent(playlistId)}/tracks/order?return=receipt`, {
          method: "PUT", body: { trackIds: job.trackIds }, timeoutMs: 0, accountScope: accountOwner
        });
        writes.confirmed = job.request.queue;
        writes.confirmedPlaylist = confirmedPlaylistOrder(data, playlistId, job.request);
        job.request.confirmedPlaylist = writes.confirmedPlaylist;
        job.resolve(data);
      } catch (error) {
        job.request.rollbackQueue = restoreQueueOrder(writes.confirmed, job.request.rollbackQueue);
        job.request.confirmedPlaylist = writes.confirmedPlaylist;
        job.reject(error);
      } finally {
        const next = writes.pending;
        writes.pending = null;
        if (next) void send(next);
        else playlistOrderWrites.delete(key);
      }
    }
  }

  async function persistPlaylistQueueOrder(request) {
    const playlistId = state.mode === "playlist" ? String(state.playlistId || "").trim() : "";
    if (!playlistId) return null;
    // A restored queue can outlive the list that supplied it.
    const queueOwner = playbackQueueOwner;
    if (!queueOwner?.playlist || queueOwner.mixedLists || queueOwner.key !== batchListKey()
      || queueOwner.sourceUrl !== request.sourceUrl || !isAccountOwnerCurrent(queueOwner.account)) return null;
    const owner = trackPreferences.owner(request.sourceUrl, request.accountOwner);
    if (request.queue.some(track => {
      const source = trackPreferences.ownerOf(track);
      return source && !trackPreferences.sameOwner(source, owner);
    })) return null;
    const trackIds = uniqueTrackIds(request.queue);
    if (!trackIds.length) return null;
    const data = await writePlaylistQueueOrder(playlistId, trackIds, request);
    if (!data || !request.isCurrent()) return data;
    state.status = "歌单顺序已保存";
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

  function normalizeQueueTrack(track) {
    if (!track?.id) return null;
    return trackPreferences.clone(track, {
      title: track.title || track.fileName || "未知歌曲",
      artist: track.artist || "未知歌手",
      album: track.album || "未知专辑"
    });
  }

  function captureTrackPreferenceUi() {
    return { sequence: ++trackPreferenceUiIntent, generation: musicRenderGeneration,
      sourceUrl: getActiveUrl(), route: JSON.stringify(musicRouteParams()),
      shell: els.viewContent?.querySelector(".music-mobile-shell") };
  }

  async function toggleFavorite(track) {
    if (track === state.current && currentPlaybackUrl
      && trackPreferences.ownerOf(track)?.sourceUrl !== currentPlaybackUrl.replace(/\/+$/u, "")) return;
    const ui = captureTrackPreferenceUi();
    const result = await trackPreferences.favorite(track);
    publishTrackPreference(result, ui);
  }

  async function setTrackRating(track, rating) {
    if (track === state.current && currentPlaybackUrl
      && trackPreferences.ownerOf(track)?.sourceUrl !== currentPlaybackUrl.replace(/\/+$/u, "")) return;
    const ui = captureTrackPreferenceUi();
    const result = await trackPreferences.rating(track, rating);
    publishTrackPreference(result, ui);
  }

  function beginPlaylistAddition({ requireSameQueue = false } = {}) {
    const sourceUrl = getActiveUrl();
    const accountOwner = captureAccountOwner(sourceUrl);
    const surface = els.viewContent?.querySelector(".music-mobile-playlist-actions-sheet")
      || els.viewContent?.querySelector(".music-mobile-playlist-sheet")
      || els.viewContent?.querySelector(".music-mobile-queue-sheet")
      || els.viewContent?.querySelector(".music-mobile-shell");
    if (!moduleActive || accountOwner.owner === "pending" || !surface?.isConnected) return null;
    const generation = musicRenderGeneration;
    const mutation = ++playlistMutationGeneration;
    const selection = openTrackGeneration;
    const playbackSession = playReportSession;
    const queue = state.queue;
    const route = JSON.stringify(musicRouteParams());
    const surfaceState = () => JSON.stringify([state.fullscreen, state.queueOpen, state.queueManageOpen,
      state.playlistSheetOpen, state.playlistActionTrackId, state.trackActionId, state.settingsOpen,
      state.sleepSheetOpen, state.playbackSheetOpen, state.searchOpen]);
    const initialSurfaceState = surfaceState();
    return {
      sourceUrl,
      isCurrent: () => moduleActive && generation === musicRenderGeneration
        && mutation === playlistMutationGeneration && getActiveUrl() === sourceUrl
        && isAccountOwnerCurrent(accountOwner) && openTrackGeneration === selection
        && playReportSession === playbackSession && JSON.stringify(musicRouteParams()) === route
        && surface.isConnected && els.viewContent?.contains(surface)
        && surfaceState() === initialSurfaceState && (!requireSameQueue || state.queue === queue),
      canReplaceQueue: () => state.queue === queue
    };
  }

  async function createPlaylistFromPrompt(options = {}) {
    const name = window.prompt("歌单名称", defaultPlaylistName());
    const clean = String(name || "").trim();
    if (!clean) return null;
    const addTrackId = String(options.addTrackId || (options.addCurrent ? state.current?.id : "") || "").trim();
    const operation = beginPlaylistAddition();
    if (!operation) return null;
    try {
      const data = await playlistReceipts.create(operation.sourceUrl, {
        name: clean,
        ...(addTrackId ? { trackIds: [addTrackId] } : {})
      }, operation.isCurrent);
      if (!operation.isCurrent() || !data) return null;
      const playlist = data?.playlist || null;
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return null;
      data.acknowledge();
      if (playlist?.id && addTrackId) {
        state.playlistSheetOpen = false;
        state.playlistActionTrackId = "";
        state.status = `已加入「${playlist.name || "歌单"}」`;
        renderShell();
        return playlist;
      }
      if (playlist?.id && options.openAfterCreate) {
        updateListParams({
          mode: "playlist",
          playlistId: playlist.id,
          smartId: "",
          favorite: false,
          query: "",
          artistId: "",
          albumId: "",
          genre: ""
        }, { resetSearch: true });
      } else {
        renderShell();
      }
      return playlist;
    } catch (error) {
      if (!operation.isCurrent()) return null;
      state.status = error?.message || "创建歌单失败，请稍后重试";
      renderShell();
      throw error;
    }
  }

  async function saveQueueAsPlaylist() {
    const trackIds = queueTrackIds();
    if (!trackIds.length) {
      state.status = "播放队列为空";
      renderShell();
      return null;
    }
    const name = window.prompt("歌单名称", defaultQueuePlaylistName());
    const clean = String(name || "").trim();
    if (!clean) return null;
    const operation = beginPlaylistAddition({ requireSameQueue: true });
    if (!operation) return null;
    state.status = "正在保存播放队列";
    // Keep the originating queue sheet mounted while its write is pending.
    if (els.viewMeta) els.viewMeta.textContent = state.status;
    try {
      const data = await playlistReceipts.create(operation.sourceUrl, {
        name: clean,
        description: "从播放队列保存",
        trackIds
      }, operation.isCurrent);
      if (!operation.isCurrent() || !data) return null;
      const playlist = data?.playlist || null;
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return null;
      data.acknowledge();
      state.queueOpen = false;
      state.queueManageOpen = false;
      if (playlist?.id) {
        updateListParams({
          mode: "playlist",
          playlistId: playlist.id,
          smartId: "",
          favorite: false,
          query: "",
          artistId: "",
          albumId: "",
          genre: ""
        }, { resetSearch: true });
      } else {
        state.status = "播放队列已保存";
        renderShell();
      }
      return playlist;
    } catch (error) {
      if (!operation.isCurrent()) return null;
      state.status = error?.message || "播放队列保存失败，请稍后重试";
      renderShell();
      throw error;
    }
  }

  async function addCurrentToPlaylist(playlistId) {
    return addTrackToPlaylist(playlistId, state.current?.id);
  }

  async function addTrackToPlaylist(playlistId, trackId) {
    const id = String(playlistId || "").trim();
    const targetTrackId = String(trackId || "").trim();
    if (!id || !targetTrackId) return;
    const operation = beginPlaylistAddition();
    if (!operation) return;
    try {
      const data = await postJson(operation.sourceUrl, `/api/music/playlists/${encodeURIComponent(id)}/tracks`, {
        trackId: targetTrackId
      });
      if (!operation.isCurrent()) return;
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return;
      state.playlistSheetOpen = false;
      state.playlistActionTrackId = "";
      const playlistName = (state.playlists || []).find((item) => item.id === id)?.name || data.playlist?.name || "歌单";
      state.status = `已加入「${playlistName}」`;
      if (state.mode === "playlist" && state.playlistId === id) {
        state.data = data;
        state.playlist = data.playlist || selectedPlaylist();
        if (operation.canReplaceQueue()) {
          if (Array.isArray(data.tracks)) replaceListQueue(data.tracks);
          rememberPlaybackQueue();
        }
      }
      renderShell();
    } catch (error) {
      if (!operation.isCurrent()) return;
      state.status = error?.message || "加入歌单失败，请稍后重试";
      renderShell();
      throw error;
    }
  }

  function currentPlaylistForAction() {
    // A catalogue hint can supply a title before the detail read completes.
    // Only the accepted detail can authorize an edit or a removal.
    if (!moduleActive || state.mode !== "playlist" || !batchListOwner?.playlist || !collectionDataCurrent()
        || state.data?.playlist?.id !== state.playlistId || !Array.isArray(state.data.tracks)
        || (musicRenderGuard && !musicRenderGuard()) || musicRenderGuard?.signal?.aborted) return null;
    return state.data.playlist;
  }

  function beginPlaylistMutation(playlist) {
    if (!playlist || currentPlaylistForAction() !== playlist) return null;
    const playlistId = playlist.id;
    const sourceUrl = getActiveUrl();
    const generation = musicRenderGeneration;
    const mutation = ++playlistMutationGeneration;
    const accountOwner = captureAccountOwner(sourceUrl);
    const selection = openTrackGeneration;
    const playbackSession = playReportSession;
    const queue = state.queue;
    return {
      sourceUrl,
      isCurrent: () => moduleActive && generation === musicRenderGeneration
        && mutation === playlistMutationGeneration && getActiveUrl() === sourceUrl
        && state.mode === "playlist" && state.playlistId === playlistId
        && isAccountOwnerCurrent(accountOwner)
        && openTrackGeneration === selection && playReportSession === playbackSession,
      canReplaceQueue: () => state.queue === queue
    };
  }

  async function removeTrackFromCurrentPlaylist(trackId) {
    const playlist = currentPlaylistForAction();
    const id = String(trackId || "").trim();
    if (!playlist || !id) return;
    const track = state.data.tracks.find(item => item.id === id);
    if (!track) return;
    const { id: playlistId, name: playlistName = "当前歌单" } = playlist;
    const ok = window.confirm(`从「${playlistName}」移出${track?.title ? `《${track.title}》` : "这首歌"}？`);
    if (!ok) return;
    const operation = beginPlaylistMutation(playlist);
    if (!operation) return;
    try {
      const data = await deleteJson(operation.sourceUrl, `/api/music/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(id)}`);
      if (!operation.isCurrent()) return;
      state.data = data;
      state.playlist = data.playlist || selectedPlaylist();
      if (operation.canReplaceQueue()) {
        replaceListQueue(Array.isArray(data.tracks) ? data.tracks : []);
        rememberPlaybackQueue();
      }
      state.status = "已移出歌单";
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return;
      renderShell();
    } catch (error) {
      if (!operation.isCurrent()) return;
      state.status = error?.message || "移出歌单失败";
      renderShell();
      throw error;
    }
  }

  async function deleteCurrentPlaylist() {
    const playlist = currentPlaylistForAction();
    if (!playlist) return;
    const { id: playlistId, name: playlistName = "当前歌单" } = playlist;
    const ok = window.confirm(`删除歌单「${playlistName}」？不会删除本地歌曲文件。`);
    if (!ok) return;
    const operation = beginPlaylistMutation(playlist);
    if (!operation) return;
    try {
      await deleteJson(operation.sourceUrl, `/api/music/playlists/${encodeURIComponent(playlistId)}`);
      if (!operation.isCurrent()) return;
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return;
      state.status = "歌单已删除";
      state.playlistId = "";
      state.playlist = null;
      updateListParams({
        mode: "library",
        playlistId: "",
        smartId: "",
        favorite: false,
        query: "",
        artistId: "",
        albumId: "",
        genre: ""
      }, { resetSearch: true });
    } catch (error) {
      if (!operation.isCurrent()) return;
      state.status = error?.message || "歌单删除失败";
      renderShell();
      throw error;
    }
  }

  async function editCurrentPlaylist() {
    const playlist = currentPlaylistForAction();
    if (!playlist) return;
    const playlistId = playlist.id;
    const name = window.prompt("歌单名称", playlist?.name || "");
    if (name === null) return;
    const cleanName = String(name || "").trim();
    if (!cleanName) return;
    const description = window.prompt("歌单说明", playlist?.description || "");
    if (description === null) return;
    const operation = beginPlaylistMutation(playlist);
    if (!operation) return;
    try {
      const data = await putJson(operation.sourceUrl, `/api/music/playlists/${encodeURIComponent(playlistId)}`, {
        name: cleanName,
        description: String(description || "").trim()
      });
      if (!operation.isCurrent()) return;
      state.data = data;
      state.playlist = data.playlist || selectedPlaylist();
      if (operation.canReplaceQueue() && Array.isArray(data.tracks)) replaceListQueue(data.tracks);
      state.status = "歌单已更新";
      await loadPlaylists(operation.isCurrent);
      if (!operation.isCurrent()) return;
      renderShell();
    } catch (error) {
      if (!operation.isCurrent()) return;
      state.status = error?.message || "歌单更新失败";
      renderShell();
      throw error;
    }
  }

  function downloadTrack(track) {
    if (!track?.downloadUrl) return;
    const target = absoluteUrl(getActiveUrl(), track.downloadUrl);
    const link = document.createElement("a");
    link.href = target;
    link.download = track.fileName || track.title || "music";
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  }

  function patchTrackPreferenceRecords(result) {
    const { owner, patch, field } = result;
    const belongs = record => record?.activeUrl?.replace(/\/+$/u, "") === owner.sourceUrl
      && record.accountOwner === owner.accountScope.owner && record.accountRevision === owner.accountScope.revision;
    const saved = readLastTrackPreference();
    if (belongs(saved) && saved.trackId === patch.id && saved.track?.id === patch.id
      && saved.track[field] !== patch[field]) {
      writeLastTrackPreference({ ...saved, track: { ...saved.track, [field]: patch[field] } });
    }
    const queue = readPlaybackQueuePreference();
    if (belongs(queue) && Array.isArray(queue.queue)
      && queue.queue.some(track => track.id === patch.id && track[field] !== patch[field])) {
      writePlaybackQueuePreference({ ...queue, queue: queue.queue.map(track => track.id === patch.id
        ? { ...track, [field]: patch[field] } : track) });
    }
  }

  function publishTrackPreference(result, ui) {
    if (!result || !trackPreferences.current(result.owner)) return;
    duplicateSearchPages.delete(state.data?.rawTracks);
    const { owner, patch, field, error } = result;
    const belongs = track => track?.id === patch.id
      && trackPreferences.sameOwner(trackPreferences.ownerOf(track), owner);
    for (const track of new Set([state.current, ...(state.queue || []), ...(state.data?.tracks || []),
      ...(state.data?.rawTracks || []), ...(state.summary?.recent || []), ...(state.summary?.topPlayed || [])])) {
      if (belongs(track)) track[field] = patch[field];
    }
    patchTrackPreferenceRecords(result);
    if (!moduleActive) return;
    for (const node of els.viewContent.querySelectorAll("[data-music-preference-binding]")) {
      const binding = trackPreferenceBindings.get(node);
      if (!binding) continue;
      if (belongs(binding.track)) {
        binding.track[field] = patch[field];
        binding.update();
      }
    }
    const currentUi = ui.sequence === trackPreferenceUiIntent && ui.generation === musicRenderGeneration
      && ui.sourceUrl === getActiveUrl() && ui.route === JSON.stringify(musicRouteParams())
      && ui.shell?.isConnected && els.viewContent.querySelector(".music-mobile-shell") === ui.shell;
    if (!currentUi) return;
    if (error) {
      const message = field === "favorite"
        ? `未能确认收藏状态，当前保留${patch.favorite ? "收藏" : "未收藏"}状态，可重试：${error.message || "请求失败"}`
        : `未能确认评分，当前保留${patch.rating ? ` ${patch.rating} 星` : "未评分"}，可重试：${error.message || "请求失败"}`;
      trackPreferenceError?.node?.remove();
      const node = document.createElement("div");
      node.className = "status-text error";
      node.setAttribute("role", "alert");
      node.setAttribute("aria-live", "assertive");
      node.textContent = message;
      const playbackBody = field === "rating" && isCurrentPlaybackSettingsSession(playbackSettingsSession)
        && belongs(playbackSettingsSession.track)
        ? playbackSettingsSession.sheet.querySelector(".music-mobile-playback-settings-body") : null;
      (playbackBody || ui.shell).prepend(node);
      state.status = message;
      els.viewMeta.textContent = message;
      trackPreferenceError = { owner, id: patch.id, field, message, node };
      throw new Error(message);
    }
    if (trackPreferenceError?.id === patch.id && trackPreferenceError.field === field
      && trackPreferences.sameOwner(trackPreferenceError.owner, owner)) {
      if (state.status === trackPreferenceError.message) state.status = "";
      trackPreferenceError.node.remove();
      trackPreferenceError = null;
      els.viewMeta.textContent = state.status || musicMeta(state.data);
    }
  }

  function reportPlayedOnce({ claim = true } = {}) {
    if (claim) void refreshProgressClock();
    if (progressClaimRequired) return;
    const record = currentProgressRecord();
    const reportKey = record ? `${playReportSession}:${record.trackId}` : "";
    if (!record || state.playReportedTrackId === record.trackId) return;
    playedReport ||= createMusicPlayedReport(progressSession);
    progressWriter.reportPlayed({ ...record, ...playedReport, reportKey, session: playReportSession });
  }

  function saveProgressSoon(positionOverride = null) {
    const record = currentProgressRecord(positionOverride);
    progressWriter.save(record, { delayMs: 800 });
  }

  function saveProgress(positionOverride = null) {
    const record = currentProgressRecord(positionOverride);
    progressWriter.save(record, { immediate: true });
  }

  function currentProgressRecord(positionOverride = null) {
    const track = state.current;
    const playback = currentAudioPlayback();
    if (!playback || (attachedAudioPlayback() !== playback && playback.pendingSeek === null)) return null;
    if (positionOverride === null && !playback.metadataReady && playback.pendingSeek === null) return null;
    const { activeUrl } = playback;
    const current = playback.pendingSeek ?? (audio.ended ? 0 : audio.currentTime);
    const record = {
      ...captureMusicProgressOwner(activeUrl),
      trackId: track.id,
      positionMs: positionOverride === null ? Math.round((Number.isFinite(current) ? current : 0) * 1000) : Number(positionOverride || 0),
      durationMs: Math.round((playback.metadataReady && Number.isFinite(audio.duration) ? audio.duration : 0) * 1000) || track.durationMs || 0
    };
    const captured = progressSession?.trackId === track.id && progressSession.activeUrl === activeUrl ? progressSession.capture(record) : record;
    resumePositions.remember(captured);
    return captured;
  }

  function cancelProgressClock() {
    progressClockRequest?.controller.abort();
    progressClockRequest = null;
  }

  async function refreshProgressClock() {
    const playback = currentAudioPlayback();
    if (!playback || progressHidden) return;
    const { trackId, activeUrl, accountScope } = playback;
    if (progressClockRequest?.trackId === trackId && progressClockRequest.activeUrl === activeUrl
        && progressClockRequest.session === playReportSession) return;
    cancelProgressClock();
    const request = { trackId, activeUrl, session: playReportSession, controller: new AbortController() };
    progressClockRequest = request;
    try {
      const data = await fetchJson(activeUrl, `/api/music/tracks/${encodeURIComponent(trackId)}/progress-session`, {
        method: "POST", body: progressSession?.id ? { previousSessionId: progressSession.id } : {}, signal: request.controller.signal, accountScope
      });
      if (progressClockRequest !== request || request.controller.signal.aborted || progressHidden
          || currentAudioPlayback() !== playback) return;
      const next = createMusicProgressSession(trackId, activeUrl, data?.progressSessionStartedAt, data?.progressSessionId);
      if (!next) return;
      if (next.id !== progressSession?.id) progressSession = next;
      const reportPending = progressClaimRequired;
      progressClaimRequired = false;
      saveProgress();
      if (reportPending) reportPlayedOnce({ claim: false });
    } catch {
      // Failed or cancelled clock reads cannot relabel previously queued work.
    } finally {
      if (progressClockRequest === request) progressClockRequest = null;
    }
  }

  function updatePlaybackUi() {
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(state.current?.durationMs || 0) / 1000;
    const current = Number(audio.currentTime || 0);
    const playing = Boolean(state.current && !audio.paused);
    state.playing = playing;
    const owner = mountedMusicShell;
    const miniPlayer = owner?.miniPlayer;
    if (miniPlayer?.isConnected && owner.shell.parentElement === els.viewContent) {
      updateMountedMiniPlayerTrack(miniPlayer);
      miniPlayer.classList.toggle("is-playing", playing);
    }
    if (progressBindings.length) {
      const currentLabel = formatSeconds(current);
      const totalLabel = formatSeconds(duration);
      const progressValue = duration > 0 ? String(Math.round((current / duration) * 1000)) : "0";
      const progressDisabled = !state.current;
      const symbol = playing ? "pause" : "play";
      const label = playLabel(playing);
      for (const binding of progressBindings) {
        if (binding.current && binding.current.textContent !== currentLabel) binding.current.textContent = currentLabel;
        if (binding.total && binding.total.textContent !== totalLabel) binding.total.textContent = totalLabel;
        if (binding.progress) {
          if (binding.progress.value !== progressValue) binding.progress.value = progressValue;
          if (binding.progress.disabled !== progressDisabled) binding.progress.disabled = progressDisabled;
        }
        if (binding.playButton) {
          if (binding.playButton.dataset.musicSymbol !== symbol) setMusicSymbol(binding.playButton, symbol);
          if (binding.playButton.getAttribute("aria-label") !== label) binding.playButton.setAttribute("aria-label", label);
          if (binding.playButton.title !== label) binding.playButton.title = label;
        }
      }
    }
    updateStaticPlaybackControls(playing);
    updateMediaSession(duration, current);
  }

  function updateStaticPlaybackControls(playing) {
    const owner = mountedMusicShell;
    const playbackToggle = owner?.playbackToggle;
    if (playbackToggle?.isConnected && owner.shell.parentElement === els.viewContent) {
      const label = state.current ? (playing ? "暂停" : "继续") : "播放";
      const disabled = !state.queue.length;
      if (playbackToggle.textContent !== label) playbackToggle.textContent = label;
      if (playbackToggle.disabled !== disabled) playbackToggle.disabled = disabled;
    }

    const currentId = String(state.current?.id || "");
    const rowsKey = JSON.stringify([playbackRowsGeneration, currentId, playing]);
    if (rowsKey === playbackRowsKey) return;
    playbackRowsKey = rowsKey;
    const trackRows = ".music-mobile-list .music-mobile-track";
    const markedRows = `${trackRows}[data-current]`;
    const escapedId = currentId && globalThis.CSS?.escape?.(currentId);
    let targetRows = currentId ? trackRows : markedRows;
    if (escapedId) targetRows = `${markedRows}, ${trackRows}[data-track-id="${escapedId}"]`;
    for (const row of els.viewContent?.querySelectorAll(targetRows) || []) {
      const isCurrent = Boolean(currentId && row.dataset.trackId === currentId);
      const isPlaying = isCurrent && playing;
      row.classList.toggle("active", isCurrent);
      row.classList.toggle("playing", isPlaying);
      if (isCurrent) row.dataset.current = "true";
      else delete row.dataset.current;

      const index = row.querySelector(".music-mobile-track-index");
      if (!index) continue;
      const bars = index.querySelector(".music-mobile-playing-bars");
      if (isPlaying && !bars) {
        index.textContent = "";
        index.append(renderPlayingBars());
      } else if (!isPlaying && bars) {
        const position = Math.max(0, Number(row.dataset.trackIndex || 0));
        index.textContent = String(position + 1).padStart(2, "0");
      }
    }
  }

  function captureMusicSearchFocus() {
    const input = els.viewContent?.querySelector(".music-mobile-search-input");
    if (!input || document.activeElement !== input) return null;
    return {
      start: input.selectionStart,
      end: input.selectionEnd,
      direction: input.selectionDirection
    };
  }

  function restoreMusicSearchFocus(snapshot) {
    if (!snapshot) return;
    window.requestAnimationFrame(() => {
      if (pendingSearchFocus !== snapshot || controlFocus.current()) return;
      const input = els.viewContent?.querySelector(".music-mobile-search-input");
      if (!input || input.disabled || (!state.searchOpen && !state.query)) {
        if (!state.searchOpen && !state.query && pendingSearchFocus === snapshot) pendingSearchFocus = null;
        return;
      }
      input.focus({ preventScroll: true });
      if (typeof input.setSelectionRange === "function") {
        try {
          input.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction || "none");
        } catch {}
      }
      if (!state.loading && pendingSearchFocus === snapshot) pendingSearchFocus = null;
    });
  }

  function installMediaSessionHandlers() {
    if (mediaSessionInstalled || !("mediaSession" in navigator)) return;
    mediaSessionInstalled = true;
    setMediaAction("play", () => {
      if (!state.current) togglePlayback();
      else if (audio?.paused) playAudio();
    });
    setMediaAction("pause", () => {
      if (audio && !audio.paused) pauseAudio();
    });
    setMediaAction("previoustrack", () => playAdjacent(-1).catch(() => {}));
    setMediaAction("nexttrack", () => playAdjacent(1).catch(() => {}));
    setMediaAction("seekbackward", (details = {}) => seekRelative(-Number(details.seekOffset || 10)));
    setMediaAction("seekforward", (details = {}) => seekRelative(Number(details.seekOffset || 10)));
    setMediaAction("seekto", (details = {}) => {
      if (!audio || typeof details.seekTime !== "number") return;
      if (!seekCurrentAudio(Math.max(0, details.seekTime))) return;
      void refreshProgressClock();
      updatePlaybackUi();
      if (state.fullscreen) updateLyricHighlight(true);
    });
  }

  function setMediaAction(action, handler) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {}
  }

  function seekRelative(offsetSeconds) {
    const playback = currentAudioPlayback();
    if (!playback) return;
    const duration = playback.metadataReady && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(state.current?.durationMs || 0) / 1000;
    const current = playback.pendingSeek ?? (playback.metadataReady ? Number(audio.currentTime || 0) : 0);
    const target = Math.max(0, Math.min(duration || Number.MAX_SAFE_INTEGER, current + Number(offsetSeconds || 0)));
    if (!seekCurrentAudio(target)) return;
    void refreshProgressClock();
    updatePlaybackUi();
    if (state.fullscreen) updateLyricHighlight(true);
  }

  function updateMediaSession(duration = 0, current = 0) {
    if (!("mediaSession" in navigator)) return;
    const track = state.current;
    if (!track) {
      state.mediaSessionTrackId = "";
      navigator.mediaSession.playbackState = "none";
      return;
    }
    if (state.mediaSessionTrackId !== track.id) {
      state.mediaSessionTrackId = track.id;
      if ("MediaMetadata" in window) {
        const artwork = track.coverUrl
          ? [{ src: absoluteUrl(getActiveUrl(), track.coverUrl), sizes: "512x512" }]
          : [];
        navigator.mediaSession.metadata = new window.MediaMetadata({
          title: track.title || "未知歌曲",
          artist: track.artist || "未知歌手",
          album: track.album || "未知专辑",
          artwork
        });
      }
    }
    navigator.mediaSession.playbackState = state.playing ? "playing" : "paused";
    if (typeof navigator.mediaSession.setPositionState === "function" && duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: audio?.playbackRate || 1,
          position: Math.max(0, Math.min(duration, current || 0))
        });
      } catch {}
    }
  }

  function cancelLyricHighlight() {
    if (lyricRaf) window.cancelAnimationFrame(lyricRaf);
    lyricRaf = 0;
    lyricForcePending = false;
  }

  function updateLyricHighlight(force = false) {
    if (!state.fullscreen) return;
    lyricForcePending ||= force;
    if (lyricRaf) return;
    lyricRaf = window.requestAnimationFrame(() => {
      lyricRaf = 0;
      const forceFollow = lyricForcePending;
      lyricForcePending = false;
      const lines = state.lyrics?.lines || [];
      if (!state.fullscreen || !lines.length || !audio) return;
      const index = lyricIndexAt(lines, lyricPlaybackTime());
      if (!forceFollow && index === currentLyricIndex) return;
      currentLyricIndex = index;
      if (state.fullPanel !== "lyrics") {
        updateCoverLyricPeek(index);
        return;
      }
      const page = mountedFullPlayer?.lyricPage;
      if (page?.source !== lines || !page.lines.isConnected) return;
      const following = !state.lyricFollowPaused;
      const pageChanged = following && renderLyricPage(page, index);
      const row = markLyricRow(page, index);
      if (row && following) centerLyricLine(row, { smooth: !forceFollow && !pageChanged });
    });
  }

  function lyricPlaybackTime() {
    return Math.round((audio?.currentTime || 0) * 1000) + 180;
  }

  function lyricIndexAt(lines, timeMs) {
    let times = lyricTimesByLines.get(lines);
    if (!times) {
      times = new Float64Array(lines.length);
      let latest = -Infinity;
      for (let index = 0; index < lines.length; index += 1) {
        // Match the original scan even when a later line has an earlier timestamp.
        latest = Math.max(latest, Number(lines[index].timeMs || 0));
        times[index] = latest;
      }
      lyricTimesByLines.set(lines, times);
    }
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (times[middle] <= timeMs) low = middle + 1;
      else high = middle;
    }
    return Math.max(0, low - 1);
  }

  function centerLyricLine(item, options = {}) {
    const container = item?.closest?.(".music-mobile-full-lyric-lines");
    if (!container) return;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const target = Math.max(0, Math.min(maxScroll, item.offsetTop - ((container.clientHeight - item.offsetHeight) / 2)));
    container.scrollTo({
      top: target,
      behavior: options.smooth ? "smooth" : "auto"
    });
  }

  function updateCoverLyricPeek(index) {
    const peek = mountedFullPlayer?.full.querySelector(".music-mobile-cover-lyric");
    if (!peek) return;
    const pair = lyricPair(index);
    const current = peek.querySelector("strong");
    const next = peek.querySelector("small");
    if (current) current.textContent = pair.current || "暂无歌词";
    if (next) next.textContent = pair.next || trackMeta(state.current || {});
  }

  function lyricPair(index) {
    const lines = state.lyrics?.lines || [];
    if (!lines.length) return { current: "", next: "" };
    const safeIndex = Math.max(0, Math.min(lines.length - 1, Number(index || 0)));
    const current = String(lines[safeIndex]?.text || "").trim();
    for (let nextIndex = safeIndex + 1; nextIndex < lines.length; nextIndex += 1) {
      const next = String(lines[nextIndex]?.text || "").trim();
      if (next) return { current, next };
    }
    return { current, next: "" };
  }

  function setLyricFollowPaused(paused) {
    if (state.lyricFollowPaused === paused) return;
    state.lyricFollowPaused = paused;
    const button = mountedFullPlayer?.lyricPage?.follow;
    if (button) {
      button.classList.toggle("visible", paused);
      button.tabIndex = paused ? 0 : -1;
    }
  }

  function resumeLyricFollow() {
    const page = mountedFullPlayer?.lyricPage;
    setLyricFollowPaused(false);
    if (page?.follow === document.activeElement) page.lines.focus({ preventScroll: true });
    updateLyricHighlight(true);
  }

  function hasLyrics() {
    return Boolean((state.lyrics?.lines || []).length);
  }

  function normalizeFullPanel(panel, track) {
    const value = panel === "cover" ? "cover" : "lyrics";
    if (!track) return value;
    return value === "lyrics" && !hasLyrics() ? "cover" : value;
  }

  function updateListParams(patch = {}, options = {}) {
    const focusIntent = options.controlFocus || null;
    controlFocus.retain(focusIntent);
    cancelMusicPagination();
    cancelCollectionSearch();
    mountedSearchController?.abort();
    const searchFocus = controlFocus.current() ? null : captureMusicSearchFocus();
    if (searchFocus) pendingSearchFocus = searchFocus;
    if (Object.prototype.hasOwnProperty.call(patch, "mode")) state.mode = normalizeMode(patch.mode);
    if (Object.prototype.hasOwnProperty.call(patch, "dashboard")) state.dashboard = Boolean(patch.dashboard);
    if (Object.prototype.hasOwnProperty.call(patch, "searchScope")) state.searchScope = normalizeSearchScope(patch.searchScope, state.mode);
    if (Object.prototype.hasOwnProperty.call(patch, "favorite")) state.favorite = Boolean(patch.favorite);
    if (Object.prototype.hasOwnProperty.call(patch, "smartId")) state.smartId = String(patch.smartId || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "playlistId")) state.playlistId = String(patch.playlistId || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "query")) state.query = String(patch.query || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "sort")) state.sort = normalizeSort(patch.sort);
    if (Object.prototype.hasOwnProperty.call(patch, "artistSort")) state.artistSort = String(patch.artistSort || "count") === "name" ? "name" : "count";
    if (Object.prototype.hasOwnProperty.call(patch, "albumSort")) state.albumSort = normalizeAlbumSort(patch.albumSort);
    if (Object.prototype.hasOwnProperty.call(patch, "artistId")) state.artistId = String(patch.artistId || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "albumId")) state.albumId = String(patch.albumId || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "genre")) state.genre = String(patch.genre || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "language")) state.language = String(patch.language || "").trim();
    if (Object.prototype.hasOwnProperty.call(patch, "mode") && state.mode !== "smart" && !Object.prototype.hasOwnProperty.call(patch, "smartId")) state.smartId = "";
    if (Object.prototype.hasOwnProperty.call(patch, "mode") && state.mode !== "playlist" && !Object.prototype.hasOwnProperty.call(patch, "playlistId")) state.playlistId = "";
    if (state.smartId) {
      state.mode = "smart";
      state.favorite = false;
    }
    if (state.playlistId) {
      state.mode = "playlist";
      state.favorite = false;
      state.smartId = "";
    }
    if (state.mode !== "smart") state.smartId = "";
    if (state.mode !== "playlist") state.playlistId = "";
    state.collectionQuery = "";
    if (state.mode === "artists") state.searchScope = "artists";
    else if (state.mode === "albums") state.searchScope = "albums";
    else if (state.mode !== "library") state.searchScope = "all";
    if (!["library", "artists", "albums"].includes(state.mode)) {
      state.artistId = "";
      state.albumId = "";
      state.genre = "";
      state.language = "";
    }
    const focusedLibraryControls = state.mode === "library"
      && !state.dashboard
      && !state.favorite
      && !state.query
      && !state.smartId
      && !state.playlistId;
    if (!focusedLibraryControls) {
      state.libraryFiltersOpen = false;
      state.libraryFilterScrollTop = 0;
      state.sortSheetOpen = false;
    }
    if (state.mode !== "history") state.historyActionsOpen = false;
    if (options.resetSearch) state.searchOpen = false;
    const restoreScrollY = options.preserveScroll ? window.scrollY : 0;
    if (!options.preserveScroll) window.scrollTo(0, 0);
    routeControlFocus = focusIntent;
    try {
      showView("music", musicRouteParams(), {
        skipHistory: true,
        replaceHistory: true,
        restoreScrollY
      });
    } finally {
      if (routeControlFocus === focusIntent) {
        routeControlFocus = null;
        controlFocus.cancel(focusIntent);
      }
    }
    if (!options.preserveScroll) {
      window.requestAnimationFrame(() => window.scrollTo(0, 0));
      window.setTimeout(() => window.scrollTo(0, 0), 80);
    }
  }

  function musicRouteParams() {
    return {
      mode: state.mode,
      ...(!state.dashboard ? { dashboard: "0" } : {}),
      ...(state.query || state.collectionQuery ? { query: state.query || state.collectionQuery } : {}),
      ...(state.query && state.searchScope !== "all" ? { searchScope: state.searchScope } : {}),
      ...(state.sort !== DEFAULT_SORT && state.mode !== "smart" ? { sort: state.sort } : {}),
      ...(state.favorite ? { favorite: "1" } : {}),
      ...(state.query && state.searchFavorite ? { searchFavorite: "1" } : {}),
      ...(state.query && state.searchLyrics ? { searchLyrics: "1" } : {}),
      ...(state.query && state.searchMinRating ? { searchMinRating: String(state.searchMinRating) } : {}),
      ...(state.query && state.searchQuality ? { searchQuality: state.searchQuality } : {}),
      ...(state.smartId ? { smartId: state.smartId } : {}),
      ...(state.playlistId ? { playlistId: state.playlistId } : {}),
      ...(state.artistId ? { artistId: state.artistId } : {}),
      ...(state.albumId ? { albumId: state.albumId } : {}),
      ...(state.genre ? { genre: state.genre } : {}),
      ...(state.language ? { language: state.language } : {}),
      ...(state.mode === "artists" && state.artistSort !== "count" ? { artistSort: state.artistSort } : {}),
      ...(state.mode === "albums" && state.albumSort !== "updated" ? { albumSort: state.albumSort } : {})
    };
  }

  function musicTitle() {
    if (state.mode === "artists") return state.language ? `${state.language}歌手` : "歌手浏览";
    if (state.mode === "albums") return state.language ? `${state.language}专辑` : "专辑浏览";
    if (state.mode === "history") return "最近播放";
    if (state.mode === "playlist") return selectedPlaylist()?.name || state.playlist?.name || "歌单";
    if (state.smartId) return selectedSmartPlaylist()?.name || "智能歌单";
    if (state.genre) return state.genre;
    if (state.albumId) return selectedAlbumTitle() || "专辑";
    if (state.artistId) return selectedArtistName() || "歌手";
    if (state.language) return `${state.language}音乐`;
    if (state.favorite) return "收藏歌曲";
    return "音乐";
  }

  function musicMeta(data = state.data) {
    const summary = data?.summary || state.summary || {};
    const total = data?.total ?? state.queue.length;
    const totals = summary.totals || {};
    const scope = [state.language, selectedArtistName(), selectedAlbumTitle(), state.genre].filter(Boolean).join(" · ");
    if (state.loading) return state.status || "正在读取";
    if (state.mode === "artists") return `${formatNumber(total || 0)} 位歌手 · ${state.artistSort === "name" ? "按名称" : "歌曲最多"}`;
    if (state.mode === "albums") return `${formatNumber(total || 0)} 张专辑 · ${{ updated: "最近入库", title: "按名称", year: "按年份", tracks: "歌曲最多" }[state.albumSort] || "最近入库"}`;
    if (state.mode === "history") return `${formatNumber(total || 0)} 首 · 最近播放`;
    if (data?.relevance) {
      const visible = Number(data?.tracks?.length || 0);
      return visible && visible < Number(total || 0)
        ? `${formatNumber(visible)} 首 · ${formatNumber(total || 0)} 个文件 · 按匹配度`
        : `${formatNumber(total || 0)} 首 · 按匹配度`;
    }
    if (state.mode === "playlist") {
      const playlist = selectedPlaylist() || state.playlist;
      return `${formatNumber(total || 0)} 首${playlist?.updatedAt ? ` · 更新于 ${shortDate(playlist.updatedAt)}` : ""}`;
    }
    if (state.smartId) {
      const smart = selectedSmartPlaylist();
      return `${formatNumber(total || 0)} 首${smart?.description ? ` · ${smart.description}` : ""}`;
    }
    if (state.favorite) return `${formatNumber(total || 0)} 首 · 收藏${scope ? ` · ${scope}` : ""}`;
    if (scope) return `${formatNumber(total || 0)} 首 · ${scope}`;
    if (totals.tracks) {
      return `${formatCompact(totals.tracks)} 首 · ${formatCompact(totals.albums)} 专辑 · ${formatBytes(totals.bytes || 0)}`;
    }
    return `${formatNumber(total || 0)} 首`;
  }

  function trackMeta(track = {}) {
    return [track.artist || "未知歌手", track.album || "未知专辑"].filter(Boolean).join(" · ");
  }

  function selectedArtistName() {
    if (!state.artistId) return "";
    return selectedArtist()?.name || state.data?.tracks?.find((track) => track.artist)?.artist || "";
  }

  function selectedAlbumTitle() {
    if (!state.albumId) return "";
    return selectedAlbum()?.title || state.data?.tracks?.find((track) => track.album)?.album || "";
  }

  function selectedArtist() {
    if (!state.artistId) return null;
    const artists = Array.isArray(state.data?.artists) ? state.data.artists : [];
    return artists.find((artist) => artist.id === state.artistId) || null;
  }

  function selectedAlbum() {
    if (!state.albumId) return null;
    const albums = Array.isArray(state.data?.albums) ? state.data.albums : [];
    return albums.find((album) => album.id === state.albumId) || null;
  }

  function selectedSmartPlaylist() {
    if (!state.smartId) return null;
    const fromData = state.data?.smartPlaylist;
    if (fromData?.id === state.smartId) return fromData;
    const cached = state.smartPlaylist?.id === state.smartId ? state.smartPlaylist : null;
    return (state.smartPlaylists || []).find((item) => item.id === state.smartId) || cached;
  }

  function selectedPlaylist() {
    if (!state.playlistId) return null;
    const fromData = state.data?.playlist;
    if (fromData?.id === state.playlistId) return fromData;
    const cached = state.playlist?.id === state.playlistId ? state.playlist : null;
    return (state.playlists || []).find((item) => item.id === state.playlistId) || cached;
  }

  function installLifecycle() {
    window.addEventListener("fanhaoActiveServerChanged", () => {
      playlistReceipts.cancel({ forgetAccount: true });
      refreshPlaylistReceiptUi();
      closeQueuePosition(false);
      closeQueueSearch(false);
      retireBatchList();
      ownsBatchPlaybackQueue();
      retireTrackAudioPreparation();
      cancelCollectionSearch();
      mountedSearchController?.abort();
    });
    window.addEventListener("fanhaoAccountOwnerChanged", (event) => {
      if (event.detail?.current?.origin === captureAccountOwner(getActiveUrl()).origin) {
        playlistReceipts.cancel({ forgetAccount: true });
        refreshPlaylistReceiptUi();
        closeQueuePosition(false);
        closeQueueSearch(false);
        mountedSearchController?.abort();
        cancelCollectionSearch();
        retireBatchList();
        ownsBatchPlaybackQueue();
      }
      if (trackAudioPreparation && !isAccountOwnerCurrent(trackAudioPreparation.accountScope)) retireTrackAudioPreparation();
    });
    window.addEventListener("fanhaoAccountOwnerConfirmed", (event) => playlistReceipts.confirmAccount(event.detail));
    window.addEventListener("fanhaoViewWillRender", () => {
      if (!routeControlFocus) controlFocus.cancel();
      pendingSearchFocus = null;
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        progressHidden = true;
        cancelProgressClock();
        progressWriter.flushKeepalive(currentProgressRecord());
      } else {
        progressHidden = false;
        progressWriter.resume();
      }
    });
    window.addEventListener("pagehide", () => {
      playlistReceipts.cancel({ retainNotice: true });
      miniFullscreenSession = null;
      pendingSearchFocus = null;
      progressHidden = true;
      cancelProgressClock();
      progressWriter.flushKeepalive(currentProgressRecord());
    });
    window.addEventListener("pageshow", () => {
      refreshPlaylistReceiptUi();
      progressHidden = false;
      progressWriter.resume();
    });
    window.addEventListener("fanhaoViewChanged", (event) => {
      if (event.detail?.view !== "music") {
        miniFullscreenSession = null;
        playbackSettingsSession = null;
        state.fullscreen = false;
        state.queueOpen = false;
        state.queueManageOpen = false;
        state.playlistSheetOpen = false;
        state.sleepSheetOpen = false;
        state.playbackSheetOpen = false;
        state.settingsOpen = false;
        state.trackActionId = "";
        state.playlistActionTrackId = "";
        document.body.classList.remove("music-player-open");
        document.body.classList.remove("music-search-open");
      }
      if (!audio) return;
      updatePlaybackUi();
    });
  }

  function deactivate() {
    playlistReceipts.cancel();
    controlFocus.cancel();
    cancelLyricHighlight();
    closeQueuePosition(false);
    closeQueueSearch(false);
    retireBatchList();
    mountedQueueList = null;
    mountedMusicShell = mountedFullPlayer = null;
    musicRenderGuard = null;
    progressBindings = [];
    miniFullscreenSession = null;
    playbackSettingsSession = null;
    routeControlFocus = null;
    pendingSearchFocus = null;
    cancelMusicPagination();
    cancelCollectionSearch();
    moduleActive = false;
    disposeMusicSearchPendingWork();
    mountedSearchController?.abort();
    state.fullscreen = false;
    state.queueOpen = false;
    state.queueManageOpen = false;
    state.playlistSheetOpen = false;
    state.sleepSheetOpen = false;
    state.playbackSheetOpen = false;
    state.settingsOpen = false;
    state.trackActionId = "";
    state.playlistActionTrackId = "";
    document.body.classList.remove("music-player-open");
    document.body.classList.remove("music-search-open");
  }

  return {
    closeFullscreen,
    handleBack,
    deactivate,
    renderMusicList
  };
}
