package local.fanhao.library;
import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Layout;
import android.text.TextUtils;
import android.util.LruCache;
import android.util.Log;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.animation.PathInterpolator;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.audio.AudioBecomingNoisyManager;
import androidx.media3.common.util.Clock;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.database.StandaloneDatabaseProvider;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.datasource.cache.CacheDataSink;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.CacheKeyFactory;
import androidx.media3.datasource.cache.CacheWriter;
import androidx.media3.datasource.cache.ContentMetadata;
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;
import androidx.recyclerview.widget.RecyclerView;
import androidx.viewpager2.widget.ViewPager2;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
@UnstableApi
public class NativeShortVideoActivity extends Activity {
  private static final String TAG = "NativeShortVideo";
  public static final String EXTRA_VIDEOS_JSON = "videosJson";
  public static final String EXTRA_START_INDEX = "startIndex";
  public static final String EXTRA_START_ID = "startId";
  public static final String EXTRA_BASE_URL = "baseUrl";
  public static final String EXTRA_FEED_URL = "feedUrl";
  public static final String EXTRA_NEXT_OFFSET = "nextOffset";
  public static final String EXTRA_NEXT_CURSOR = "nextCursor";
  public static final String EXTRA_HAS_MORE = "hasMore";
  public static final String EXTRA_OPEN_AUTHOR_PANEL = "openAuthorPanel";
  private static final String PREFS_NAME = "fanhao.shortVideo.native";
  private static final String PREF_MUTED = "muted";
  private static final String PREF_VIDEO_FIT_MODE = "videoFitMode";
  private static final String PREF_AUTO_NEXT = "autoNext";
  private static final String PREF_FOLLOWED_AUTHOR_KEYS = "followedAuthorKeys";
  private static final long STAGE_DOUBLE_TAP_MS = 280;
  private static final long GALLERY_IMAGE_AUTO_ADVANCE_MS = 4000;
  private static final float HORIZONTAL_GESTURE_RATIO = 1.25f;
  private static final PathInterpolator PAGE_SETTLE_INTERPOLATOR = new PathInterpolator(0.22f, 0.66f, 0.32f, 1f);
  private static final int LONG_PRESS_CANCEL_DISTANCE_DP = 6;
  private static final PathInterpolator GALLERY_SETTLE_INTERPOLATOR = new PathInterpolator(0.2f, 0.82f, 0.28f, 1f);
  private static final int FEED_PAGE_LIMIT = 18;
  private static final int AUTHOR_PAGE_LIMIT = 18;
  private static final int SEARCH_PAGE_LIMIT = 24;
  private static final long VIDEO_CACHE_MAX_BYTES = 512L * 1024L * 1024L;
  private static final long NEXT_VIDEO_PREFETCH_BYTES = 4L * 1024L * 1024L;
  private static final long FEED_CACHE_MAX_AGE_MS = 5L * 60L * 1000L;
  private static final int FRAME_CACHE_MAX_KB = 48 * 1024;
  private static final int PLAYER_COVER_MAX_WIDTH = 720;
  private static final int PLAYER_COVER_MAX_HEIGHT = 1280;
  private static final int THUMBNAIL_MAX_SIZE = 512;
  private final Handler mainHandler = new Handler(Looper.getMainLooper());
  private final ExecutorService executor = Executors.newFixedThreadPool(4);
  private final NativeShortVideoPrefetchController videoPrefetch = new NativeShortVideoPrefetchController();
  private final NativeShortVideoPlaybackFallback playbackFallback = new NativeShortVideoPlaybackFallback(mainHandler, executor);
  private final NativeShortVideoStandby standby = new NativeShortVideoStandby(mainHandler, this::createVideoPlayer, playbackFallback);
  private String cachedPrefixOwner = "";
  private int videoPrefetchIndex = -1;
  private int feedDirection = 1;
  private int dragDestination = -1;
  private boolean allowStandby;
  private final NativeShortVideoFrameLoader<Bitmap> frameLoading = new NativeShortVideoFrameLoader<>();
  private volatile FrameLoadingWindow frameLoadingWindow = new FrameLoadingWindow(Collections.emptySet(), "");
  private final Set<String> pendingAuthorFollowKeys = Collections.synchronizedSet(new HashSet<>());
  private final LruCache<String, Bitmap> frameCache = new LruCache<String, Bitmap>(FRAME_CACHE_MAX_KB) {
    @Override
    protected int sizeOf(String key, Bitmap value) {
      return Math.max(1, value.getAllocationByteCount() / 1024);
    }
  };
  // The main thread owns thumbnail subscriptions and cache publication.
  private final Map<String, Set<ImageView>> thumbnailTargets = new HashMap<>();
  private final NativeShortVideoFeedReader feedReader = new NativeShortVideoFeedReader(FEED_PAGE_LIMIT, FEED_CACHE_MAX_AGE_MS);
  private final NativeShortVideoFeedPaging feedPaging = new NativeShortVideoFeedPaging();
  private final NativeShortVideoFeedRequests feedRequests = new NativeShortVideoFeedRequests();
  private final List<ShortVideoItem> videos = new ArrayList<>();
  private final Map<Integer, ShortVideoHolder> attachedHolders = new HashMap<>();
  private final Map<Integer, ExoPlayer> playerCache = new HashMap<>();
  private final Map<Integer, PlayerView> playerViews = new HashMap<>();
  private final Map<String, int[]> decodedVideoSizes = new HashMap<>();
  private final Map<String, Integer> galleryPositions = new HashMap<>();
  private final Set<Integer> failedPlayerIndexes = new HashSet<>();
  private FailedVideoRetry failedVideoRetry;
  private final Set<String> followedAuthorKeys = new HashSet<>();
  private final List<ScreenState> navigationStack = new ArrayList<>();
  private ExoPlayer activePlayer;
  private ExoPlayer gallerySegmentPlayer;
  private PlayerView gallerySegmentView;
  private int gallerySegmentFeedIndex = -1;
  private int gallerySegmentMediaIndex = -1;
  private String gallerySegmentUrl = "";
  private long gallerySegmentGeneration;
  private MediaItem gallerySegmentRenderedSource;
  private String gallerySegmentItemId = "";
  private GallerySegmentCallback gallerySegmentRetryOwner;
  private long gallerySegmentRetryStatusGeneration = -1;
  private ExoPlayer gallerySoundPlayer;
  private int gallerySoundFeedIndex = -1;
  private String gallerySoundUrl = "";
  private long gallerySoundGeneration;
  private NativeShortVideoCacheLifecycle<VideoCacheResource> videoCacheLifecycle;
  private NativeShortVideoCacheDataSourceFactory videoPlaybackDataSourceFactory;
  private volatile long videoPrefetchGeneration;
  private volatile String videoPrefetchOwner = "";
  private volatile boolean destroying;
  private ViewPager2 pager;
  private ScaleGestureDetector galleryScaleDetector;
  private ShortVideoHolder galleryScaleHolder;
  private ShortVideoAdapter adapter;
  private TextView statusView;
  private long statusGeneration;
  private NativeShortVideoDeleteStatusView deleteStatusView;
  private TextView topInfoView;
  private ImageView topSearchButton;
  private ImageView topBackButton;
  private NativeShortVideoFeedSearchController feedSearchController;
  private FrameLayout rootView;
  private View authorOverlay;
  private View playbackToolbarOverlay;
  private NativeShortVideoCommentsController commentsController;
  private NativeShortVideoDeleteController deleteController;
  private ExoPlayer commentsPausedVideo;
  private ExoPlayer commentsPausedGallerySegment;
  private ExoPlayer commentsPausedGallerySound;
  private boolean commentsResumeVideo;
  private boolean commentsResumeGallerySegment;
  private boolean commentsResumeGallerySound;
  private long commentsAudioInterruptionGeneration;
  private String commentsPausedItemId;
  private ShortVideoHolder commentsPausedHolder;
  private Object commentsVideoSourceOwner, commentsSegmentSourceOwner, commentsSoundSourceOwner;
  private int commentsPausedIndex = -1;
  private ScreenState currentScreen;
  private final NativeShortVideoFeedPlayback feedPlayback = new NativeShortVideoFeedPlayback();
  private AudioBecomingNoisyManager audioInterruptionManager;
  private String apiBaseUrl;
  private NativeShortVideoActionPreferences actionPreferences;
  private final NativeShortVideoActionSnapshots actionSnapshots = new NativeShortVideoActionSnapshots();
  private final NativeShortVideoActionResult acknowledgedActionResult = new NativeShortVideoActionResult();
  private String pendingFeedUrl;
  private int pendingStartIndex;
  private int nextFeedOffset;
  private String nextFeedCursor = "";
  private boolean hasMoreVideos;
  private boolean loadingMoreVideos;
  private volatile int currentIndex = -1;
  private int pendingPlayIndex = -1;
  private PlaybackRequest selectedPlaybackRequest;
  private Runnable pendingPlaybackRunnable;
  private Runnable pendingPrepareRunnable;
  private Runnable progressRunnable;
  private final NativeShortVideoSeekSession progressSeekSession = new NativeShortVideoSeekSession();
  private ShortVideoHolder progressSeekHolder;
  private Runnable progressSeekFrame;
  private ExoPlayer progressDurationPlayer;
  private Object progressDurationSource;
  private long progressDurationMs;
  private Runnable systemInfoRunnable;
  private Runnable pendingStageTapRunnable;
  private StageGestureOwner pendingStageTapOwner;
  private StageGestureOwner stageTouchOwner;
  private ShortVideoHolder stageTouchHolder;
  private View stageTouchView;
  private long stageGestureGeneration;
  private Runnable galleryAutoAdvanceRunnable;
  private int galleryAutoAdvanceFeedIndex = -1;
  private int galleryAutoAdvanceMediaIndex = -1;
  private long galleryAutoAdvanceDueAtMs;
  private NativeShortVideoGalleryImageReadiness galleryAutoAdvanceReadiness;
  private GallerySearchAdvancePause gallerySearchAdvancePause;
  private long lastStageTapAt;
  private long pageSelectedAtMs;
  private long loggedFramePageSelectedAtMs;
  private int pageSelectedIndex = -1;
  private boolean suppressPagerGestureCommit;
  private int lastStageTapIndex = -1;
  private boolean framePrefetchEnabled;
  private long createdAtMs;
  private boolean loggedFirstFrame;
  private boolean muted;
  private boolean videoFitMode = true;
  private boolean autoNext;
  private GalleryContinuation galleryContinuation;
  private boolean controlsHidden;
  private boolean openAuthorPanelOnStart;
  private volatile boolean activityResumed;
  private boolean pausedForLifecycle;
  private boolean resumePlaybackAfterPause;
  private NativeShortVideoFeedPlayback.Snapshot checkpointLifecyclePlayback, checkpointOverlayPlayback;
  private ShortVideoItem checkpointLifecycleItem, checkpointOverlayItem;
  private NativeShortVideoCheckpoint.Recovery checkpointRecovery;
  private NativeShortVideoRecovery.NativeOwner nativeSession;
  private NativeShortVideoScreenAwake screenAwake;
  private long screenAwakeRetryGeneration;
  private static final String CHECKPOINT_KEY = "shortVideo.checkpoint.key";
  private static final String CHECKPOINT_SCOPE = "shortVideo.checkpoint.scope";
  private static final String CHECKPOINT_VERSION = "shortVideo.checkpoint.version";
  private static final String CHECKPOINT_FAILED = "shortVideo.checkpoint.failed";
  @Override
  protected void onCreate(@Nullable Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    nativeSession = NativeShortVideoRecovery.attach(this, savedInstanceState);
    if (nativeSession != null && nativeSession.isRejected()) { finish(); return; }
    createdAtMs = SystemClock.elapsedRealtime();
    requestWindowFeature(Window.FEATURE_NO_TITLE);
    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
    hideSystemBars();
    readControlPreferences();
    initializeAudioInterruptionHandling();
    initializeVideoCache();
    apiBaseUrl = getIntent().getStringExtra(EXTRA_BASE_URL);
    pendingFeedUrl = getIntent().getStringExtra(EXTRA_FEED_URL);
    actionPreferences = new NativeShortVideoActionPreferences(
      getSharedPreferences(PREFS_NAME, MODE_PRIVATE),
      apiBase()
    );
    pendingStartIndex = Math.max(0, getIntent().getIntExtra(EXTRA_START_INDEX, 0));
    nextFeedOffset = Math.max(0, getIntent().getIntExtra(EXTRA_NEXT_OFFSET, 0));
    nextFeedCursor = String.valueOf(getIntent().getStringExtra(EXTRA_NEXT_CURSOR));
    if ("null".equals(nextFeedCursor)) nextFeedCursor = "";
    hasMoreVideos = getIntent().getBooleanExtra(EXTRA_HAS_MORE, false);
    feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
    openAuthorPanelOnStart = getIntent().getBooleanExtra(EXTRA_OPEN_AUTHOR_PANEL, false);
    readVideos();
    acceptServerActionSnapshots(videos, actionSnapshots.revision());
    actionPreferences.reconcile(videos);
    String requestedStartId = String.valueOf(getIntent().getStringExtra(EXTRA_START_ID));
    int requestedStartIndex = findVideoIndex(videos, requestedStartId);
    if (requestedStartIndex >= 0) pendingStartIndex = requestedStartIndex;
    buildUi();
    initializeScreenAwake();
    deleteController = createDeleteController();
    deleteController.restorePending(apiBase());
    currentScreen = captureFeedScreen();
    syncPendingVideoActions(true);
    if (restorePlaybackCheckpoint(nativeSession == null ? savedInstanceState : nativeSession.restoreState(savedInstanceState))) return;
    if (!videos.isEmpty()) {
      int initialIndex = Math.max(0, Math.min(pendingStartIndex, videos.size() - 1));
      if (openAuthorPanelOnStart) openInitialAuthorScreen(initialIndex);
      else startPlaybackAt(initialIndex);
    } else if (pendingFeedUrl != null && !pendingFeedUrl.trim().isEmpty()) {
      showStatus("正在读取短视频");
      loadFeedAsync(pendingFeedUrl, pendingStartIndex);
    } else {
      showStatus("没有可播放的短视频");
    }
  }
  @Override
  protected void onSaveInstanceState(@NonNull Bundle outState) {
    savePlaybackCheckpoint(outState);
    super.onSaveInstanceState(outState);
  }

  private String checkpointScope() {
    return NativeShortVideoCheckpoint.scope(getIntent().getStringExtra(EXTRA_BASE_URL), getIntent().getStringExtra(EXTRA_FEED_URL),
      getIntent().getStringExtra(EXTRA_VIDEOS_JSON), getIntent().getStringExtra(EXTRA_START_ID), getIntent().getIntExtra(EXTRA_START_INDEX, 0));
  }

  private File checkpointDirectory() {
    return new File(getNoBackupFilesDir(), "short-video-checkpoints");
  }

  private FeedScreenState captureCheckpointFeed() {
    int index = pager == null ? currentIndex : pager.getCurrentItem();
    if (index < 0 || index >= videos.size()) index = Math.max(0, currentIndex);
    ShortVideoItem item = index < videos.size() ? videos.get(index) : null;
    NativeShortVideoFeedPlayback.Snapshot playback = null;
    if (item != null) {
      int media = item.isGallery() ? galleryPositions.getOrDefault(item.id, 0) : -1;
      GallerySegmentCallback segmentOwner = item.isGallery() ? captureGallerySegmentCallback(activePlayer) : null;
      boolean activeOwner = currentIndex == index && activePlayer != null && (item.isGallery()
        ? segmentOwner != null && segmentOwner.owns() : playerCache.get(index) == activePlayer && playbackFallback.isBoundToItem(activePlayer, item));
      GallerySoundCallback soundOwner = item.isGallery() ? captureGallerySoundCallback(gallerySoundPlayer) : null;
      boolean activeSoundOwner = soundOwner != null && soundOwner.owns() && gallerySoundFeedIndex == index;
      if ((feedSearchOpen() || commentsOpen()) && checkpointOverlayItem == item && checkpointOverlayPlayback != null) {
        NativeShortVideoFeedPlayback.Snapshot overlay = checkpointOverlayPlayback.resolvedAt(feedPlayback.audioInterruptionGeneration());
        // Transient search/comments views are dismissed by recreation. Keep their
        // paused media quiet until a new explicit play, rather than playing under a lost overlay.
        playback = NativeShortVideoFeedPlayback.Snapshot.fromSaved(item.id, media,
          overlay.hasVideo() ? overlay.videoPosition() : null, false, overlay.hasSound() ? overlay.soundPosition() : null,
          false, false, overlay.gallerySourceKey, feedPlayback.audioInterruptionGeneration());
      } else if (pausedForLifecycle && checkpointLifecycleItem == item && checkpointLifecyclePlayback != null) {
        NativeShortVideoFeedPlayback.Snapshot saved = checkpointLifecyclePlayback.resolvedAt(feedPlayback.audioInterruptionGeneration());
        playback = NativeShortVideoFeedPlayback.Snapshot.fromSaved(item.id, media,
          saved.hasVideo() ? (activeOwner && activePlayer != null ? Math.max(0L, activePlayer.getCurrentPosition()) : saved.videoPosition()) : null,
          saved.videoRequested(), saved.hasSound() ? (activeSoundOwner
            ? Math.max(0L, gallerySoundPlayer.getCurrentPosition()) : saved.soundPosition()) : null,
          saved.soundRequested(), saved.automaticAdvanceRequested, saved.gallerySourceKey, feedPlayback.audioInterruptionGeneration());
      } else {
        playback = feedPlayback.captureForRecreation(item.id, media, activeOwner ? activePlayer : null,
          activeSoundOwner ? gallerySoundPlayer : null);
        PlaybackRequest request = selectedPlaybackRequest;
        if (request != null && !request.committed && request.item == item && request.index == index
          && !playback.hasVideo() && !playback.hasSound()) {
          boolean requested = request.audioGeneration == feedPlayback.audioInterruptionGeneration();
          boolean video = !item.isGallery() || (media >= 0 && media < item.galleryItems.size() && item.galleryItems.get(media).isVideo());
          playback = NativeShortVideoFeedPlayback.Snapshot.fromSaved(item.id, media, video ? 0L : null, requested,
            item.isGallery() && item.sound.isPlayable() ? 0L : null, requested, requested,
            checkpointGallerySourceKey(item, media), feedPlayback.audioInterruptionGeneration());
        }
        if (!item.isGallery() && !playback.hasVideo()) {
          long position = failedVideoRetry != null && failedVideoRetry.item == item ? failedVideoRetry.position : 0L;
          playback = NativeShortVideoFeedPlayback.Snapshot.fromSaved(item.id, -1, position, false, null, false, false, null,
            feedPlayback.audioInterruptionGeneration());
        }
      }
    }
    return new FeedScreenState(videos, pendingFeedUrl, nextFeedOffset, nextFeedCursor, hasMoreVideos, index, playback);
  }

  private void rememberCheckpointLifecycle() {
    FeedScreenState feed = captureCheckpointFeed();
    checkpointLifecycleItem = feed.items.isEmpty() ? null : feed.items.get(feed.playbackIndex());
    checkpointLifecyclePlayback = feed.playback;
  }

  private String checkpointGallerySourceKey(ShortVideoItem item, int index) {
    if (!item.isGallery() || index < 0 || index >= item.galleryItems.size()) return null;
    GalleryMedia media = item.galleryItems.get(index);
    return (media.isVideo() ? "video:" : "image:") + media.url;
  }

  private void rememberCheckpointOverlay() {
    checkpointOverlayPlayback = null; checkpointOverlayItem = null;
    FeedScreenState feed = captureCheckpointFeed();
    checkpointOverlayItem = feed.items.isEmpty() ? null : feed.items.get(feed.playbackIndex());
    checkpointOverlayPlayback = feed.playback;
  }

  private void savePlaybackCheckpoint(Bundle outState) {
    if (isFinishing() || destroying) return;
    outState.putInt(CHECKPOINT_VERSION, NativeShortVideoCheckpoint.VERSION);
    String scope = checkpointScope(); outState.putString(CHECKPOINT_SCOPE, scope);
    try {
      FeedScreenState feed = captureCheckpointFeed();
      if (feed.items.isEmpty()) {
        if (checkpointRecovery != null) {
          String key = NativeShortVideoCheckpoint.saveRecovery(checkpointDirectory(), scope, checkpointRecovery, System.currentTimeMillis());
          outState.putString(CHECKPOINT_KEY, key); outState.putBoolean(CHECKPOINT_FAILED, false);
          if (nativeSession != null) nativeSession.publish(scope, key);
        } else {
          outState.remove(CHECKPOINT_KEY); outState.putBoolean(CHECKPOINT_FAILED, true);
          if (nativeSession != null) nativeSession.invalidateCheckpoint();
        }
        return;
      }
      List<ScreenState> stack = new ArrayList<>();
      for (ScreenState entry : navigationStack) stack.add(checkpointResolvedScreen(entry));
      ScreenState current = currentScreen instanceof AuthorScreenState ? ((AuthorScreenState) currentScreen).copy() : feed;
      String key = NativeShortVideoCheckpoint.save(checkpointDirectory(), scope,
        new NativeShortVideoCheckpoint.State(feed, current, stack), System.currentTimeMillis());
      outState.putString(CHECKPOINT_KEY, key); outState.putBoolean(CHECKPOINT_FAILED, false);
      if (nativeSession != null) nativeSession.publish(scope, key);
    } catch (Exception error) {
      outState.remove(CHECKPOINT_KEY); outState.putBoolean(CHECKPOINT_FAILED, true);
      if (nativeSession != null) nativeSession.invalidateCheckpoint();
      Log.w(TAG, "playback checkpoint unavailable", error);
    }
  }

  private ScreenState checkpointResolvedScreen(ScreenState screen) {
    if (!(screen instanceof FeedScreenState)) return ((AuthorScreenState) screen).copy();
    FeedScreenState feed = (FeedScreenState) screen;
    return new FeedScreenState(feed.items, feed.feedUrl, feed.nextOffset, feed.nextCursor, feed.hasMore, feed.currentIndex,
      feed.playback == null ? null : feed.playback.resolvedAt(feedPlayback.audioInterruptionGeneration()));
  }

  private boolean restorePlaybackCheckpoint(Bundle savedState) {
    if (savedState == null || !savedState.containsKey(CHECKPOINT_VERSION)) return false;
    try {
      if (savedState.getInt(CHECKPOINT_VERSION, -1) != NativeShortVideoCheckpoint.VERSION
        || !checkpointScope().equals(savedState.getString(CHECKPOINT_SCOPE, "")) || savedState.getBoolean(CHECKPOINT_FAILED, false)) {
        throw new java.io.IOException("invalid playback checkpoint reference");
      }
      NativeShortVideoCheckpoint.State state = NativeShortVideoCheckpoint.read(checkpointDirectory(), checkpointScope(),
        savedState.getString(CHECKPOINT_KEY, ""), System.currentTimeMillis(), feedPlayback.audioInterruptionGeneration());
      openAuthorPanelOnStart = false;
      if (state.recovery != null) {
        checkpointRecovery = state.recovery;
        showCheckpointRecovery("列表状态过大，点此恢复当前作品");
        return true;
      }
      navigationStack.clear(); navigationStack.addAll(state.backStack);
      if (state.current instanceof AuthorScreenState) {
        resetFeedScreen(state.feed, false);
        pager.setCurrentItem(state.feed.playbackIndex(), false);
        renderAuthorScreen((AuthorScreenState) state.current);
      } else renderFeedScreen((FeedScreenState) state.current);
      return true;
    } catch (Exception error) {
      Log.w(TAG, "cannot restore playback checkpoint", error);
      showCheckpointRecovery("播放状态无法恢复，请返回重新打开");
      return true;
    }
  }

  private void showCheckpointRecovery(String message) {
    cancelSelectedPlaybackRequest(); releaseAllPlayers(); attachedHolders.clear(); navigationStack.clear();
    videos.clear(); currentIndex = -1; pendingPlayIndex = -1; hasMoreVideos = false;
    openAuthorPanelOnStart = false; currentScreen = captureFeedScreen(); adapter.notifyDataSetChanged();
    showStatus(message);
    if (checkpointRecovery != null) showPersistentDeleteStatus(message, "恢复当前作品", this::retryCheckpointRecovery);
  }

  private void retryCheckpointRecovery() {
    NativeShortVideoCheckpoint.Recovery owner = checkpointRecovery;
    if (owner == null || !activityResumed || destroying || isFinishing()) return;
    String base = apiBase(); if (base.isEmpty()) return;
    String url = base + "/api/short-videos/videos/" + Uri.encode(owner.itemId);
    showStatus("正在恢复当前作品");
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<ShortVideoItem> result = new NativeShortVideoFeedTransport(8000, 12000).read(url, body -> {
        ShortVideoItem item = ShortVideoFeedContract.itemFromJson(new JSONObject(body).optJSONObject("video"), base, "");
        return new NativeShortVideoFeedTransport.Parsed<>(item, false, "");
      }, token);
      mainHandler.post(() -> {
        if (!token.isCurrent() || checkpointRecovery != owner || destroying || isFinishing()) return;
        if (!result.succeeded() || result.value == null || !owner.itemId.equals(result.value.id)) {
          showStatus(result.succeeded() ? "当前作品已不可用，请返回重新打开" : result.publicMessage()); return;
        }
        ShortVideoItem item = result.value;
        NativeShortVideoFeedPlayback.Snapshot old = owner.playback;
        int media = old == null ? (item.isGallery() ? 0 : -1) : old.mediaIndex;
        boolean sameSource = owner.sourceHash.equals(NativeShortVideoCheckpoint.sourceHash(item, media));
        media = item.isGallery() ? Math.max(0, Math.min(media, item.galleryItems.size() - 1)) : -1;
        boolean hasVideo = !item.isGallery() || item.galleryItems.get(media).isVideo();
        NativeShortVideoFeedPlayback.Snapshot playback = NativeShortVideoFeedPlayback.Snapshot.fromSaved(item.id, media,
          hasVideo ? (sameSource && old != null && old.hasVideo() ? old.videoPosition() : 0L) : null, false,
          item.isGallery() && item.sound.isPlayable() ? (sameSource && old != null && old.hasSound() ? old.soundPosition() : 0L) : null, false, false,
          checkpointGallerySourceKey(item, media),
          feedPlayback.audioInterruptionGeneration());
        checkpointRecovery = null; clearPersistentDeleteStatus();
        acceptServerActionSnapshots(Collections.singletonList(item), actionSnapshots.revision());
        renderFeedScreen(new FeedScreenState(Collections.singletonList(item), owner.feedUrl, 0, "", false, 0, playback));
        showTransientStatus("已恢复当前作品，返回可重新打开完整列表");
      });
    });
  }

  private void initializeScreenAwake() {
    screenAwake = new NativeShortVideoScreenAwake(new NativeShortVideoScreenAwake.Host() {
      @Override public NativeShortVideoScreenAwake.State readState() { return readScreenAwakeState(); }
      @Override public void setKeepScreenOn(boolean keep) { if (rootView != null) rootView.setKeepScreenOn(keep); }
    }, new NativeShortVideoScreenAwake.Scheduler() {
      @Override public void postDelayed(Runnable task, long delay) { mainHandler.postDelayed(task, delay); }
      @Override public void removeCallbacks(Runnable task) { mainHandler.removeCallbacks(task); }
    }, SystemClock::uptimeMillis);
    refreshScreenAwake();
  }

  private NativeShortVideoScreenAwake.State readScreenAwakeState() {
    boolean visible = activityResumed && !destroying && !isFinishing() && authorOverlay == null && !commentsOpen()
      && !feedSearchOpen() && playbackToolbarOverlay == null && pager != null && pager.getCurrentItem() == currentIndex
      && currentIndex >= 0 && currentIndex < videos.size();
    ShortVideoHolder holder = visible ? attachedHolders.get(currentIndex) : null;
    if (holder == null || holder.index != currentIndex) return new NativeShortVideoScreenAwake.State("", false, false, false, false);
    ShortVideoItem item = videos.get(currentIndex);
    ExoPlayer player = activePlayer;
    GallerySegmentCallback segment = item.isGallery() ? captureGallerySegmentCallback(player) : null;
    boolean ownsVideo = player != null && (item.isGallery() ? segment != null && segment.owns()
      : playerCache.get(currentIndex) == player && playbackFallback.isBoundToItem(player, item));
    GallerySoundCallback sound = item.isGallery() ? captureGallerySoundCallback(gallerySoundPlayer) : null;
    ExoPlayer soundPlayer = sound != null && sound.owns() ? gallerySoundPlayer : null;
    String owner = item.id + ":" + currentIndex + ":" + (item.isGallery() ? checkpointGallerySourceKey(item, holder.galleryIndex)
      + ":" + item.sound.previewUrl : item.streamUrl) + ":" + screenAwakeRetryGeneration;
    boolean playing = (ownsVideo && player.getPlayerError() == null && player.isPlaying())
      || (soundPlayer != null && soundPlayer.getPlayerError() == null && soundPlayer.isPlaying());
    boolean buffering = (ownsVideo && screenAwakeBuffering(player)) || screenAwakeBuffering(soundPlayer);
    boolean imageTiming = item.isGallery() && galleryAutoAdvanceRunnable != null && galleryAutoAdvanceFeedIndex == currentIndex
      && galleryAutoAdvanceMediaIndex == holder.galleryIndex && galleryAutoAdvanceReadiness == holder.galleryImageReadiness
      && isGalleryImageReady(holder, item, holder.galleryIndex) && feedPlayback.allowsAutomaticAdvance()
      && !holder.touchActive && !holder.galleryScaling && !holder.galleryPanning && !holder.galleryDragActive
      && !holder.galleryDragSettling && holder.galleryZoomScale <= 1.001f;
    return new NativeShortVideoScreenAwake.State(owner, visible, playing, buffering, imageTiming);
  }

  private boolean screenAwakeBuffering(ExoPlayer player) {
    return player != null && player.getPlayWhenReady() && player.getPlayerError() == null && player.getPlaybackState() == Player.STATE_BUFFERING
      && player.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE;
  }

  private void refreshScreenAwake() {
    if (screenAwake != null) screenAwake.refresh();
  }
  @Override
  protected void onResume() {
    super.onResume();
    activityResumed = true;
    flushSelectedPlaybackRequest();
    resumeFrameLoading();
    boolean galleryCompleting = flushGalleryContinuation();
    hideSystemBars();
    startSystemInfoUpdates();
    boolean shouldResumePlayback = pausedForLifecycle
      && resumePlaybackAfterPause
      && authorOverlay == null
      && !commentsOpen()
      && !feedSearchOpen()
      && activePlayer != null;
    Log.i(TAG, "lifecycle resume shouldPlay=" + shouldResumePlayback);
    if (!galleryCompleting && (shouldResumePlayback || feedPlayback.awaitingVideo()) && authorOverlay == null && !commentsOpen() && !feedSearchOpen()) {
      startActivePlaybackIfVisible();
    } else {
      updateActiveProgress();
    }
    if (!galleryCompleting && gallerySoundPlayer != null && currentIndex >= 0 && currentIndex < videos.size()
      && gallerySoundFeedIndex == currentIndex && authorOverlay == null && !commentsOpen() && !feedSearchOpen() && !isFinishing()
      && (gallerySoundPlayer.getPlayWhenReady() || feedPlayback.awaitingSound(gallerySoundPlayer, videos.get(currentIndex).id))) {
      feedPlayback.start(gallerySoundPlayer, true, videos.get(currentIndex).id, true);
    }
    resumeGalleryAutoAdvanceIfNeeded();
    if (currentIndex >= 0) mainHandler.post(() -> preparePlayersAround(currentIndex));
    pausedForLifecycle = false;
    resumePlaybackAfterPause = false;
    checkpointLifecyclePlayback = null; checkpointLifecycleItem = null;
    refreshScreenAwake();
    if (nativeSession != null) nativeSession.resumed();
  }
  @Override
  protected void onPause() {
    rememberCheckpointLifecycle();
    pauseSelectedPlaybackRequest();
    pauseGalleryContinuation();
    cancelVideoPrefetch();
    pauseFrameLoading();
    cancelProgressSeek();
    feedPlayback.pauseForLifecycle(activePlayer, gallerySoundPlayer);
    resumePlaybackAfterPause = authorOverlay == null
      && activePlayer != null
      && activePlayer.getPlayWhenReady()
      && activePlayer.getPlaybackState() != Player.STATE_ENDED;
    pausedForLifecycle = true;
    activityResumed = false;
    Log.i(TAG, "lifecycle pause resumePlayback=" + resumePlaybackAfterPause);
    cancelStageGestures();
    cancelGalleryAutoAdvance();
    stopSystemInfoUpdates();
    stopProgressUpdates();
    for (ExoPlayer cachedPlayer : playerCache.values()) cachedPlayer.pause();
    if (gallerySegmentPlayer != null) gallerySegmentPlayer.pause();
    if (gallerySoundPlayer != null) gallerySoundPlayer.pause();
    refreshScreenAwake();
    super.onPause();
  }
  @Override
  public void onTrimMemory(int level) {
    super.onTrimMemory(level);
    if (level >= TRIM_MEMORY_RUNNING_LOW) standby.clear();
    if (level == TRIM_MEMORY_RUNNING_LOW || level == TRIM_MEMORY_RUNNING_CRITICAL) allowStandby = false;
  }

  @Override
  protected void onDestroy() {
    cancelProgressSeek();
    gallerySearchAdvancePause = null;
    Log.i(TAG, "destroy");
    destroying = true;
    thumbnailTargets.clear();
    if (screenAwake != null) screenAwake.close();
    frameLoading.close();
    releaseAudioInterruptionHandling();
    feedRequests.close();
    if (deleteController != null) deleteController.destroy();
    if (feedSearchController != null) feedSearchController.dismiss(false);
    stopSystemInfoUpdates();
    stopProgressUpdates();
    releaseAllPlayers();
    stopVideoPrefetch();
    releaseVideoCache();
    frameCache.evictAll();
    feedReader.clear();
    executor.shutdownNow();
    if (nativeSession != null) nativeSession.destroy();
    super.onDestroy();
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus) hideSystemBars();
  }

  @Override
  public void onBackPressed() {
    if (commentsController != null && commentsController.dismiss(true)) return;
    if (feedSearchController != null && feedSearchController.dismiss(true)) return;
    if (playbackToolbarOverlay != null) {
      dismissPlaybackToolbar();
      return;
    }
    navigateBack();
  }

  private void buildUi() {
    FrameLayout root = new FrameLayout(this);
    rootView = root;
    root.setBackgroundColor(Color.BLACK);
    feedSearchController = createFeedSearchController();
    ActivityManager activityManager = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
    allowStandby = activityManager != null && !activityManager.isLowRamDevice();

    pager = new ViewPager2(this);
    galleryScaleDetector = new ScaleGestureDetector(this, new GalleryScaleListener());
    pager.setOrientation(ViewPager2.ORIENTATION_VERTICAL);
    pager.setOffscreenPageLimit(1);
    adapter = new ShortVideoAdapter();
    pager.setAdapter(adapter);
    installPagerGestureCommitObserver();
    pager.registerOnPageChangeCallback(new ViewPager2.OnPageChangeCallback() {
      @Override
      public void onPageSelected(int position) {
        handlePlaybackPageSelected(position);
      }

      @Override
      public void onPageScrollStateChanged(int state) {
        handlePlaybackPageScrollStateChanged(state);
      }
    });
    root.addView(pager, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));

    topInfoView = new TextView(this);
    topInfoView.setTextColor(0xE6FFFFFF);
    topInfoView.setTextSize(12);
    topInfoView.setTypeface(Typeface.DEFAULT_BOLD);
    topInfoView.setGravity(Gravity.LEFT | Gravity.CENTER_VERTICAL);
    topInfoView.setShadowLayer(8, 0, 2, 0xAA000000);
    topInfoView.setPadding(dp(14), dp(8), dp(88), dp(4));
    FrameLayout.LayoutParams topInfoParams = new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(42),
      Gravity.TOP
    );
    root.addView(topInfoView, topInfoParams);
    updateSystemInfo();

    topBackButton = new ImageView(this);
    topBackButton.setImageResource(androidx.appcompat.R.drawable.abc_ic_ab_back_material);
    topBackButton.setImageTintList(ColorStateList.valueOf(Color.WHITE));
    topBackButton.setPadding(dp(11), dp(11), dp(11), dp(11));
    topBackButton.setBackgroundColor(Color.TRANSPARENT);
    topBackButton.setContentDescription("返回上一页");
    topBackButton.setOnClickListener(view -> navigateBack());
    FrameLayout.LayoutParams backParams = new FrameLayout.LayoutParams(
      dp(44),
      dp(44),
      Gravity.TOP | Gravity.LEFT
    );
    backParams.topMargin = dp(42);
    backParams.leftMargin = dp(6);
    root.addView(topBackButton, backParams);

    topSearchButton = new ImageView(this);
    topSearchButton.setImageResource(android.R.drawable.ic_menu_search);
    topSearchButton.setImageTintList(ColorStateList.valueOf(Color.WHITE));
    topSearchButton.setPadding(dp(10), dp(10), dp(10), dp(10));
    topSearchButton.setBackgroundColor(Color.TRANSPARENT);
    topSearchButton.setContentDescription("搜索短视频");
    topSearchButton.setOnClickListener(view -> feedSearchController.show());
    FrameLayout.LayoutParams searchParams = new FrameLayout.LayoutParams(
      dp(44),
      dp(44),
      Gravity.TOP | Gravity.RIGHT
    );
    searchParams.topMargin = dp(42);
    searchParams.rightMargin = dp(6);
    root.addView(topSearchButton, searchParams);
    updateTopSearchButton();

    statusView = new TextView(this);
    statusView.setTextColor(Color.WHITE);
    statusView.setTextSize(15);
    statusView.setGravity(Gravity.CENTER);
    statusView.setBackgroundColor(0x88000000);
    statusView.setPadding(dp(18), dp(10), dp(18), dp(10));
    FrameLayout.LayoutParams statusParams = new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.CENTER
    );
    root.addView(statusView, statusParams);
    statusView.setVisibility(View.GONE);

    deleteStatusView = new NativeShortVideoDeleteStatusView(this, root);

    commentsController = createCommentsController();
    setContentView(root);
    hideSystemBars();
  }

  private NativeShortVideoCommentsController createCommentsController() {
    return new NativeShortVideoCommentsController(this, rootView, executor, mainHandler, new NativeShortVideoCommentsController.Host() {
      @Override public String apiBaseUrl() {
        return NativeShortVideoActivity.this.apiBaseUrl;
      }

      @Override public void beforeCommentsOpen() {
        clearPendingStageTap();
        dismissPlaybackToolbar();
        pauseForCommentsOverlay();
      }

      @Override public void afterCommentsClose(boolean restorePlayback) {
        resumeAfterCommentsOverlay(restorePlayback);
      }

      @Override public void setPlaybackAccessibilitySuppressed(boolean suppressed) {
        suppressPlaybackAccessibility(suppressed);
      }

      @Override public void showTransientStatus(String message) {
        NativeShortVideoActivity.this.showTransientStatus(message);
      }

      @Override public void hideSystemBars() {
        NativeShortVideoActivity.this.hideSystemBars();
      }

      @Override public String originalVideoUrl(ShortVideoItem item) {
        return NativeShortVideoLinks.originalUrl(item);
      }

      @Override public void openOriginalVideo(ShortVideoItem item) {
        NativeShortVideoActivity.this.openOriginalVideo(item);
      }
    });
  }

  private NativeShortVideoDeleteController createDeleteController() {
    return new NativeShortVideoDeleteController(new NativeShortVideoDeleteController.Host() {
      @Override public void post(Runnable action) {
        mainHandler.post(action);
      }

      @Override public void confirmDelete(String title, String message, Runnable onConfirm) {
        AlertDialog dialog = new AlertDialog.Builder(NativeShortVideoActivity.this)
          .setTitle(title)
          .setMessage(message)
          .setNegativeButton("取消", null)
          .setPositiveButton("删除", (ignored, which) -> onConfirm.run())
          .create();
        dialog.setOnDismissListener(ignored -> hideSystemBars());
        dialog.show();
      }

      @Override public void showTransientStatus(String message) {
        NativeShortVideoActivity.this.showTransientStatus(message);
      }

      @Override public void showPersistentStatus(String message, String actionLabel, Runnable action) {
        NativeShortVideoActivity.this.showPersistentDeleteStatus(message, actionLabel, action);
      }

      @Override public void clearPersistentStatus() {
        NativeShortVideoActivity.this.clearPersistentDeleteStatus();
      }

      @Override public void applyCommittedDelete(DeleteResult result, boolean group) {
        NativeShortVideoActivity.this.applyCommittedDelete(result, group);
      }
    }, new NativeShortVideoDeleteTransport(), new NativeShortVideoPendingJobPreferences(this));
  }

  private NativeShortVideoFeedSearchController createFeedSearchController() {
    return new NativeShortVideoFeedSearchController(this, new NativeShortVideoFeedSearchController.Host() {
      @Override public boolean isFeedLoading() {
        return loadingMoreVideos;
      }

      @Override public String currentQuery() {
        return currentFeedQuery();
      }

      @Override public Runnable pausePlayback() {
        return pausePlaybackForFeedSearch();
      }

      @Override public void applySearch(String query) {
        applyFeedSearch(query);
      }

      @Override public void showTransientStatus(String message) {
        NativeShortVideoActivity.this.showTransientStatus(message);
      }

      @Override public void hideSystemBars() {
        NativeShortVideoActivity.this.hideSystemBars();
      }
    });
  }

  private Runnable pausePlaybackForFeedSearch() {
    rememberCheckpointOverlay();
    pauseGalleryContinuation();
    cancelStageGestures();
    Runnable resumeGalleryAdvance = pauseGalleryAutoAdvanceForSearch();
    long audioGeneration = feedPlayback.audioInterruptionGeneration();
    int dialogIndex = currentIndex;
    String dialogItemId = dialogIndex >= 0 && dialogIndex < videos.size() ? videos.get(dialogIndex).id : null;
    ShortVideoHolder dialogHolder = attachedHolders.get(dialogIndex);
    ExoPlayer dialogPlayer = activePlayer;
    ExoPlayer dialogGallerySegment = gallerySegmentPlayer;
    ExoPlayer dialogGallerySound = gallerySoundPlayer;
    Object videoSourceOwner = overlayPlaybackSourceOwner(dialogPlayer);
    Object segmentSourceOwner = overlayPlaybackSourceOwner(dialogGallerySegment);
    Object soundSourceOwner = overlayPlaybackSourceOwner(dialogGallerySound);
    boolean resumeVideo = dialogPlayer != null && dialogPlayer.getPlayWhenReady() && dialogPlayer.getPlaybackState() != Player.STATE_ENDED;
    boolean resumeSegment = dialogGallerySegment != null && dialogGallerySegment.getPlayWhenReady() && dialogGallerySegment.getPlaybackState() != Player.STATE_ENDED;
    boolean resumeSound = dialogGallerySound != null && dialogGallerySound.getPlayWhenReady() && dialogGallerySound.getPlaybackState() != Player.STATE_ENDED;
    Log.i(TAG, "search overlay open video=" + resumeVideo
      + " segment=" + resumeSegment + " sound=" + resumeSound);
    if (dialogPlayer != null) dialogPlayer.pause();
    if (dialogGallerySegment != null) dialogGallerySegment.pause();
    if (dialogGallerySound != null) dialogGallerySound.pause();
    refreshScreenAwake();
    return () -> {
      if (resumeGalleryAdvance != null) resumeGalleryAdvance.run();
      if (!activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()
        || audioGeneration != feedPlayback.audioInterruptionGeneration() || currentIndex != dialogIndex
        || dialogItemId == null || dialogHolder == null || currentIndex < 0 || currentIndex >= videos.size()
        || !dialogItemId.equals(videos.get(currentIndex).id) || attachedHolders.get(dialogIndex) != dialogHolder) return;
      if (activePlayer == dialogPlayer && overlayPlaybackSourceOwner(dialogPlayer) == videoSourceOwner
        && feedPlayback.restoreOverlayPlayback(dialogPlayer, false, dialogItemId, audioGeneration, resumeVideo) && resumeVideo) startProgressUpdates();
      if (dialogGallerySegment != dialogPlayer && gallerySegmentPlayer == dialogGallerySegment
        && overlayPlaybackSourceOwner(dialogGallerySegment) == segmentSourceOwner)
        feedPlayback.restoreOverlayPlayback(dialogGallerySegment, false, dialogItemId, audioGeneration, resumeSegment);
      if (gallerySoundPlayer == dialogGallerySound && overlayPlaybackSourceOwner(dialogGallerySound) == soundSourceOwner)
        feedPlayback.restoreOverlayPlayback(dialogGallerySound, true, dialogItemId, audioGeneration, resumeSound);
      flushGalleryContinuation();
      restoreGalleryPlaybackStatus();
    };
  }

  private Object overlayPlaybackSourceOwner(ExoPlayer player) {
    if (player == null) return null;
    Object binding = playbackFallback.bindingOwner(player);
    return binding == null ? player.getCurrentMediaItem() : binding;
  }

  private boolean commentsOpen() {
    return commentsController != null && commentsController.isOpen();
  }

  private void initializeAudioInterruptionHandling() {
    if (audioInterruptionManager != null || destroying) return;
    // Player managers pause their own tracks. This listener also invalidates
    // playback saved while an overlay or the lifecycle has already paused them.
    audioInterruptionManager = new AudioBecomingNoisyManager(this, mainHandler.getLooper(), mainHandler.getLooper(),
      this::handleAudioInterruption, Clock.DEFAULT);
    audioInterruptionManager.setEnabled(true);
  }

  private void releaseAudioInterruptionHandling() {
    if (audioInterruptionManager == null) return;
    audioInterruptionManager.setEnabled(false);
    audioInterruptionManager = null;
  }

  private void handleAudioInterruption() {
    if (destroying || isFinishing()) return;
    cancelProgressSeek();
    cancelStageGestures();
    feedPlayback.interruptAudio();
    cancelGalleryAutoAdvance();
    cancelGalleryContinuation();
    gallerySearchAdvancePause = null;
    resumePlaybackAfterPause = false;
    commentsResumeVideo = false;
    commentsResumeGallerySegment = false;
    commentsResumeGallerySound = false;
    refreshScreenAwake();
  }

  private boolean feedSearchOpen() {
    return feedSearchController != null && feedSearchController.isOpen();
  }

  private void installPagerGestureCommitObserver() {
    View child = pager.getChildAt(0);
    if (!(child instanceof RecyclerView)) return;
    RecyclerView recycler = (RecyclerView) child;
    recycler.setScrollingTouchSlop(RecyclerView.TOUCH_SLOP_DEFAULT);
    recycler.setOverScrollMode(View.OVER_SCROLL_NEVER);
    FeedSwipe swipe = new FeedSwipe(recycler);
    recycler.addOnItemTouchListener(swipe);
    RecyclerView.OnFlingListener original = recycler.getOnFlingListener();
    recycler.setOnFlingListener(new RecyclerView.OnFlingListener() {
      @Override public boolean onFling(int velocityX, int velocityY) {
        if (swipe.settle(velocityY)) return true;
        return original != null && original.onFling(velocityX, velocityY);
      }
    });
  }

  // Keep ViewPager2 in charge of tracking, accessibility and selection. Only
  // replace the final fling of an uninterrupted, single-finger vertical drag.
  private final class FeedSwipe extends RecyclerView.SimpleOnItemTouchListener {
    private final RecyclerView recycler;
    private final float density = getResources().getDisplayMetrics().density;
    private int start;
    private ShortVideoItem item;
    private float startX, startY, distance;
    private Runnable pendingRelease;

    FeedSwipe(RecyclerView recycler) { this.recycler = recycler; }

    @Override public boolean onInterceptTouchEvent(@NonNull RecyclerView view, @NonNull MotionEvent event) {
      int action = event.getActionMasked();
      if (action == MotionEvent.ACTION_DOWN) {
        pendingRelease = null;
        suppressPagerGestureCommit = false;
        dragDestination = -1;
        start = pager.getCurrentItem();
        item = start >= 0 && start < videos.size() ? videos.get(start) : null;
        startX = event.getX();
        startY = event.getY();
      } else if (action == MotionEvent.ACTION_CANCEL || event.getPointerCount() != 1) {
        item = null;
        pendingRelease = null;
        dragDestination = -1;
      } else if (action == MotionEvent.ACTION_MOVE && item != null && !suppressPagerGestureCommit
        && pager.isUserInputEnabled() && isSelectedPlaybackItem(start, item)) {
        // On a second flick the preceding page may still be settling. Its
        // offset is not the direction of the new finger movement.
        float travel = startY - event.getY();
        if (Math.abs(travel) >= 6f * density && Math.abs(travel) > Math.abs(event.getX() - startX) * 1.1f) {
          int destination = start + (travel > 0 ? 1 : -1);
          if (destination != dragDestination && destination >= 0 && destination < videos.size()) {
            dragDestination = destination;
            prepareStandby(destination);
          }
        }
      } else if (action == MotionEvent.ACTION_UP && item != null) {
        distance = startY - event.getY();
        if (view.getScrollState() != RecyclerView.SCROLL_STATE_DRAGGING
          || Math.abs(distance) <= Math.abs(event.getX() - startX) * 1.1f) return false;
        // onFling consumes this synchronously. A slow release has no fling,
        // so finish it on the same UI turn, before the default snap animates.
        pendingRelease = new Runnable() {
          @Override public void run() { if (pendingRelease == this) settle(0); }
        };
        recycler.post(pendingRelease);
      }
      return false;
    }

    boolean settle(int velocityY) {
      if (pendingRelease == null) return false;
      pendingRelease = null;
      if (suppressPagerGestureCommit || !playbackPageVisible() || playbackToolbarOverlay != null
        || !isSelectedPlaybackItem(start, item) || !pager.isUserInputEnabled()) return false;
      RecyclerView.LayoutManager layout = recycler.getLayoutManager();
      View page = layout == null ? null : layout.findViewByPosition(start);
      if (page == null || page.getHeight() == 0) return false;
      int height = page.getHeight();
      int top = page.getTop() - recycler.getPaddingTop();
      int direction = NativeShortVideoSwipe.direction(distance / density, velocityY / density, -top / (float) height);
      if (start + direction < 0 || start + direction >= videos.size()) direction = 0;
      int remaining = top + direction * height;
      // An interrupted fling may already span a page. Let the pager resolve it.
      if (remaining == 0 || Math.abs(remaining) > height) return false;
      int duration = NativeShortVideoSwipe.durationMs(remaining / (float) height, velocityY / density);
      recycler.smoothScrollBy(0, remaining, PAGE_SETTLE_INTERPOLATOR, duration);
      return true;
    }
  }

  private void navigateBack() {
    dismissPlaybackToolbar();
    if (navigationStack.isEmpty()) {
      finishWithActionResult();
      return;
    }
    ScreenState previous = navigationStack.remove(navigationStack.size() - 1);
    if (previous instanceof AuthorScreenState) {
      syncAuthorReturnState((AuthorScreenState) previous);
    }
    renderScreen(previous);
  }

  private void syncAuthorReturnState(AuthorScreenState screen) {
    if (!(currentScreen instanceof FeedScreenState) || currentIndex < 0 || currentIndex >= videos.size()) return;
    ShortVideoItem current = videos.get(currentIndex);
    if (!sameAuthor(screen.seed, current)) return;
    screen.currentItem = current;
    screen.hasPlaybackContext = true;
    if (screen.page != null && findVideoIndex(screen.page.items, current.id) < 0) {
      screen.page.items.add(current);
      screen.page.total = Math.max(screen.page.total, screen.page.items.size());
    }
  }

  private void pushCurrentScreen() {
    ScreenState snapshot = captureCurrentScreen();
    if (snapshot != null) navigationStack.add(snapshot);
  }

  @Nullable
  private ScreenState captureCurrentScreen() {
    if (currentScreen instanceof AuthorScreenState) {
      return ((AuthorScreenState) currentScreen).copy();
    }
    return captureFeedScreen();
  }

  private FeedScreenState captureFeedScreen() {
    int index = currentIndex >= 0 ? currentIndex : (pager == null ? 0 : pager.getCurrentItem());
    String itemId = index >= 0 && index < videos.size() ? videos.get(index).id : null;
    return new FeedScreenState(videos, pendingFeedUrl, nextFeedOffset, nextFeedCursor, hasMoreVideos, index,
      feedPlayback.captureCurrent(itemId, galleryPositions.getOrDefault(itemId, -1), activePlayer, gallerySoundPlayer));
  }

  private void renderScreen(ScreenState screen) {
    applyCanonicalActionSnapshots(screen);
    if (screen instanceof AuthorScreenState) {
      renderAuthorScreen(((AuthorScreenState) screen).copy());
      return;
    }
    if (screen instanceof FeedScreenState) {
      renderFeedScreen(((FeedScreenState) screen).copy());
      return;
    }
    finishWithActionResult();
  }
  private void finishWithActionResult() {
    if (nativeSession != null) nativeSession.close();
    cancelVideoPrefetch();
    feedRequests.cancel();
    Intent result = acknowledgedActionResult.intent(
      actionPreferences == null ? "" : actionPreferences.serverScope());
    if (nativeSession != null) nativeSession.tagResult(result);
    setResult(RESULT_OK, result);
    finish();
  }
  private void renderFeedScreen(FeedScreenState screen) {
    applyCanonicalActionSnapshots(screen);
    removeAuthorOverlay();
    resetFeedScreen(screen, false);
    if (videos.isEmpty()) {
      if (pendingFeedUrl != null && pendingFeedUrl.trim().length() > 0) {
        showStatus("正在读取短视频");
        loadFeedAsync(pendingFeedUrl, 0);
      } else {
        showStatus("没有可播放的短视频");
      }
      return;
    }
    startPlaybackAt(screen.playbackIndex());
  }

  private void resetFeedScreen(FeedScreenState screen, boolean syncActions) {
    feedDirection = 1;
    pauseFrameLoading();
    cancelVideoPrefetch();
    feedRequests.cancel();
    releaseAllPlayers();
    feedPlayback.restore(screen.playback, galleryPositions);
    attachedHolders.clear();
    loadingMoreVideos = false;
    currentIndex = -1;
    pendingPlayIndex = -1;
    pendingFeedUrl = screen.feedUrl;
    updateTopSearchButton();
    nextFeedOffset = Math.max(0, screen.nextOffset);
    nextFeedCursor = screen.nextCursor;
    hasMoreVideos = screen.hasMore;
    feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
    videos.clear();
    videos.addAll(screen.items);
    actionSnapshots.applyAll(videos);
    actionPreferences.reconcile(videos);
    if (syncActions) syncPendingVideoActions(false);
    currentScreen = screen.copy();
    adapter.notifyDataSetChanged();
  }

  private void startPlaybackAt(int index) {
    if (videos.isEmpty()) {
      showStatus("没有可播放的短视频");
      return;
    }
    hideStatus();
    int safeIndex = Math.max(0, Math.min(index, videos.size() - 1));
    ShortVideoItem item = videos.get(safeIndex);
    pendingPlayIndex = safeIndex;
    pager.setCurrentItem(safeIndex, false);
    if (!isSelectedPlaybackItem(safeIndex, item)) return;
    requestSelectedPlayback(safeIndex, 360);
    if (playbackPageVisible()) preparePlayerAt(safeIndex);
  }

  private void openInitialAuthorScreen(int index) {
    if (videos.isEmpty()) return;
    int safeIndex = Math.max(0, Math.min(index, videos.size() - 1));
    ShortVideoItem seed = videos.get(safeIndex);
    openAuthorPanelOnStart = false;
    pendingStartIndex = safeIndex;
    pendingPlayIndex = -1;
    currentIndex = -1;
    navigationStack.clear();
    AuthorScreenState screen = new AuthorScreenState(seed, null, "works", currentFeedSort());
    screen.currentItem = null;
    screen.hasPlaybackContext = false;
    renderAuthorScreen(screen);
    Log.i(TAG, "author direct " + displayAuthor(seed));
  }

  private static final class PlaybackRequest {
    final int index;
    final ShortVideoItem item;
    final long audioGeneration, prepareDelayMs;
    boolean committed;

    PlaybackRequest(int index, ShortVideoItem item, long audioGeneration, long prepareDelayMs) {
      this.index = index; this.item = item; this.audioGeneration = audioGeneration; this.prepareDelayMs = prepareDelayMs;
    }
  }

  private boolean playbackPageVisible() {
    return activityResumed && !destroying && !isFinishing() && !openAuthorPanelOnStart
      && authorOverlay == null && !commentsOpen() && !feedSearchOpen();
  }

  private boolean isSelectedPlaybackItem(int index, ShortVideoItem item) {
    return !destroying && !isFinishing() && !openAuthorPanelOnStart && authorOverlay == null
      && pager != null && pager.getCurrentItem() == index && index >= 0 && index < videos.size() && videos.get(index) == item;
  }

  private void pauseSelectedPlaybackRequest() {
    if (pendingPlaybackRunnable != null) mainHandler.removeCallbacks(pendingPlaybackRunnable);
    pendingPlaybackRunnable = null;
    if (pendingPrepareRunnable != null) mainHandler.removeCallbacks(pendingPrepareRunnable);
    pendingPrepareRunnable = null;
  }

  private void cancelSelectedPlaybackRequest() {
    pauseSelectedPlaybackRequest();
    selectedPlaybackRequest = null;
  }

  private void requestSelectedPlayback(int index, long prepareDelayMs) {
    if (index < 0 || index >= videos.size() || !isSelectedPlaybackItem(index, videos.get(index))) return;
    cancelSelectedPlaybackRequest();
    pendingPlayIndex = index;
    selectedPlaybackRequest = new PlaybackRequest(index, videos.get(index), feedPlayback.audioInterruptionGeneration(), prepareDelayMs);
    flushSelectedPlaybackRequest();
  }

  private void flushSelectedPlaybackRequest() {
    PlaybackRequest request = selectedPlaybackRequest;
    if (request == null || request.committed || pendingPlaybackRunnable != null) return;
    if (!isSelectedPlaybackItem(request.index, request.item)) { cancelSelectedPlaybackRequest(); return; }
    if (!playbackPageVisible()) return;
    pendingPlaybackRunnable = new Runnable() {
      @Override public void run() {
        if (pendingPlaybackRunnable != this) return;
        pendingPlaybackRunnable = null;
        if (selectedPlaybackRequest != request || request.committed || !isSelectedPlaybackItem(request.index, request.item) || !playbackPageVisible()) return;
        playAt(request.index);
      }
    };
    mainHandler.post(pendingPlaybackRunnable);
  }

  private void handlePlaybackPageSelected(int position) {
    if (position < 0 || position >= videos.size() || !isSelectedPlaybackItem(position, videos.get(position))) return;
    pageSelectedAtMs = SystemClock.elapsedRealtime();
    pageSelectedIndex = position;
    Log.i(TAG, "page selected " + position);
    requestSelectedPlayback(position, activePlayer == null ? 320 : 120);
    // A warm decoder is handed off by the cancellable selection request. Do
    // not stop the outgoing page synchronously inside the scrolling callback.
    if (activePlayer == null && playbackPageVisible()) preparePlayersAround(position);
  }

  private void handlePlaybackPageScrollStateChanged(int state) {
    if (!playbackPageVisible()) return;
    if (state == ViewPager2.SCROLL_STATE_DRAGGING) { runNeighborsDuringDrag(pager.getCurrentItem()); return; }
    if (state == ViewPager2.SCROLL_STATE_IDLE) {
      int selected = pager.getCurrentItem();
      playAt(selected);
      if (currentIndex == selected) pauseInactivePlayers(selected);
    }
  }

  private void playAt(int index) {
    if (index < 0 || index >= videos.size() || !isSelectedPlaybackItem(index, videos.get(index))) return;
    ShortVideoItem item = videos.get(index);
    PlaybackRequest request = selectedPlaybackRequest;
    if (request == null || request.index != index || request.item != item) {
      cancelSelectedPlaybackRequest();
      request = new PlaybackRequest(index, item, feedPlayback.audioInterruptionGeneration(), 0);
      selectedPlaybackRequest = request;
    }
    boolean firstCommit = !request.committed;
    if (firstCommit && request.audioGeneration != feedPlayback.audioInterruptionGeneration()) {
      feedPlayback.bindWithoutAutoplay(() -> bindSelectedPlaybackAt(index));
    } else bindSelectedPlaybackAt(index);
    if (selectedPlaybackRequest == request && attachedHolders.get(index) != null && currentIndex == index) {
      request.committed = true;
      if (firstCommit) schedulePrepareAround(index, request.prepareDelayMs);
    }
  }

  private void bindSelectedPlaybackAt(int index) {
    if (index < 0 || index >= videos.size()) return;
    if (currentIndex != index) cancelGalleryContinuation();
    if (currentIndex != index) cancelStageGestures();
    if (currentIndex != index) selectVideoPrefetch(index);
    invalidateGallerySearchAdvance(index);
    boolean repeatedSelection = currentIndex == index;
    cancelGalleryAutoAdvance();
    if (!repeatedSelection && currentIndex >= 0) feedDirection = Integer.signum(index - currentIndex);
    currentIndex = index;
    refreshFrameLoadingWindow();
    ShortVideoItem item = videos.get(index);
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder == null) {
      return;
    }
    repeatedSelection &= feedPlayback.select(item.id);
    if (!item.isGallery()) bindFrame(index);

    if (item.isGallery()) {
      ExoPlayer previousVideo = repeatedSelection && gallerySegmentFeedIndex == index ? gallerySegmentPlayer : null;
      ExoPlayer previousSound = repeatedSelection && gallerySoundFeedIndex == index ? gallerySoundPlayer : null;
      String previousSegmentUrl = gallerySegmentUrl;
      int previousMediaIndex = gallerySegmentMediaIndex, previousCoverVisibility = holder.cover.getVisibility();
      if (activePlayer != null && (activePlayer != gallerySegmentPlayer || gallerySegmentFeedIndex != index)) {
        activePlayer.pause();
        activePlayer.setVolume(0f);
      }
      activePlayer = null;
      stopProgressUpdates();
      resetHolderProgress(holder);
      releaseDistantPlayers(index);
      feedPlayback.bindPreservingPause(previousVideo, previousSound, () -> {
        playGallerySound(index, item);
        bindGallery(holder, item, galleryPositions.getOrDefault(item.id, 0), 0);
      });
      if (previousVideo != null && previousVideo == gallerySegmentPlayer && !previousVideo.getPlayWhenReady()
        && gallerySegmentFeedIndex == index && gallerySegmentMediaIndex == previousMediaIndex
        && previousSegmentUrl.equals(gallerySegmentUrl)) holder.cover.setVisibility(previousCoverVisibility);
      if (!restoreGalleryPlaybackStatus()) hideStatus();
      loadMoreIfNeeded(index);
      scheduleVideoPrefetch(index);
      Log.i(TAG, "gallery " + index + " media=" + item.galleryItems.size());
      return;
    }

    if (gallerySegmentPlayer != null) stopGallerySegmentPlayback(null, true);
    if (gallerySoundPlayer != null) releaseGallerySoundPlayer();

    applyCachedFrame(holder, item);
    ExoPlayer nextPlayer = preparePlayerAt(index);
    if (nextPlayer == null) return;
    boolean alreadyActive = activePlayer == nextPlayer;
    if (alreadyActive) {
      activePlayer.setRepeatMode(activeRepeatMode());
      activePlayer.setVolume(activeVolume());
      ensurePlayerViewAt(index);
      feedPlayback.rewindEndedIfAllowed(activePlayer);
      // Pager IDLE also fires when a drag settles back on the same item.
      // Binding it again must not turn an explicit pause into a new play request.
      if (!repeatedSelection || activePlayer.getPlayWhenReady() || feedPlayback.awaitingVideo()) {
        startActivePlaybackIfVisible();
      } else updateActiveProgress();
      loadMoreIfNeeded(index);
      scheduleVideoPrefetch(index);
      releaseDistantPlayers(index);
      return;
    }
    if (activePlayer != null && activePlayer != nextPlayer) {
      activePlayer.pause();
      activePlayer.setVolume(0f);
    }
    activePlayer = nextPlayer;
    activePlayer.setRepeatMode(activeRepeatMode());
    activePlayer.setVolume(activeVolume());
    ensurePlayerViewAt(index);
    feedPlayback.rewindEndedIfAllowed(activePlayer);
    // A prepared page already shows its decoded first frame. New bindings
    // start with the cover visible; never put it back over a ready surface.
    framePrefetchEnabled = true;
    startActivePlaybackIfVisible();
    Log.i(TAG, "play " + index + " " + item.streamUrl);
    loadMoreIfNeeded(index);
    scheduleVideoPrefetch(index);
    releaseDistantPlayers(index);
  }

  private void startActivePlaybackIfVisible() {
    String itemId = currentIndex >= 0 && currentIndex < videos.size() ? videos.get(currentIndex).id : null;
    boolean visible = activityResumed && authorOverlay == null && !commentsOpen() && !feedSearchOpen() && !isFinishing();
    feedPlayback.start(activePlayer, false, itemId, visible);
    if (visible && activePlayer != null) startProgressUpdates();
    refreshScreenAwake();
  }

  private void initializeVideoCache() {
    if (videoCacheLifecycle != null) return;
    Map<String, String> requestHeaders = new HashMap<>();
    requestHeaders.put("X-FanHao-Client", "android");
    requestHeaders.put("X-FanHao-Media-Cache", "1");
    DefaultHttpDataSource.Factory httpDataSourceFactory = new DefaultHttpDataSource.Factory()
      .setConnectTimeoutMs(8000)
      .setReadTimeoutMs(12000)
      .setAllowCrossProtocolRedirects(true)
      .setDefaultRequestProperties(requestHeaders);
    DataSource.Factory network = new DefaultDataSource.Factory(getApplicationContext(), httpDataSourceFactory);
    NativeShortVideoCacheLifecycle<VideoCacheResource> owner = new NativeShortVideoCacheLifecycle<>(
      () -> createVideoCacheResource(network), VideoCacheResource::release,
      resource -> mainHandler.post(() -> {
        if (destroying || videoCacheLifecycle == null || videoCacheLifecycle.ready() != resource) return;
        if (activityResumed && currentIndex >= 0) scheduleVideoPrefetch(currentIndex);
      }), error -> Log.w(TAG, "video cache unavailable; a later source may retry", error), SystemClock::elapsedRealtime
    );
    videoCacheLifecycle = owner;
    videoPlaybackDataSourceFactory = new NativeShortVideoCacheDataSourceFactory(network,
      () -> { VideoCacheResource resource = owner.ready(); return resource == null ? null : resource.factory; },
      owner::requestInitialization, () -> !destroying && !owner.isClosed());
    owner.requestInitialization();
  }

  private VideoCacheResource createVideoCacheResource(DataSource.Factory network) throws Exception {
    SimpleCache cache = null;
    try {
      File cacheDirectory = new File(getCacheDir(), "short-video-media");
      cache = new SimpleCache(cacheDirectory, new LeastRecentlyUsedCacheEvictor(VIDEO_CACHE_MAX_BYTES),
        new StandaloneDatabaseProvider(getApplicationContext()));
      cache.checkInitialization();
      // Commit the first half of the 4 MiB prefetch while the second half is still loading.
      CacheDataSource.Factory factory = new CacheDataSource.Factory().setCache(cache)
        .setCacheWriteDataSinkFactory(new CacheDataSink.Factory().setCache(cache).setFragmentSize(2L * 1024L * 1024L))
        .setUpstreamDataSourceFactory(network).setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR);
      Log.i(TAG, "video cache ready bytes=" + cache.getCacheSpace());
      return new VideoCacheResource(cache, factory);
    } catch (Exception error) {
      if (cache != null) { try { cache.release(); } catch (Exception ignored) {} }
      throw error;
    }
  }

  private static final class VideoCacheResource {
    final SimpleCache cache;
    final CacheDataSource.Factory factory;
    private boolean released;

    VideoCacheResource(SimpleCache cache, CacheDataSource.Factory factory) {
      this.cache = cache;
      this.factory = factory;
    }

    synchronized void release() {
      if (released) return;
      released = true;
      try { cache.release(); }
      catch (Exception error) { Log.w(TAG, "video cache release failed", error); }
    }
  }

  private void releaseVideoCache() {
    NativeShortVideoCacheLifecycle<VideoCacheResource> owner = videoCacheLifecycle;
    videoCacheLifecycle = null;
    if (owner != null) owner.close(resource -> videoPrefetch.whenIdle(resource::release));
  }

  private Uri cachedMediaUri(ShortVideoItem item) {
    return cachedMediaUri(playbackFallback.playbackUrl(item));
  }

  private Uri cachedMediaUri(String url) {
    return Uri.parse(url).buildUpon()
      .appendQueryParameter("fhcache", "1")
      .build();
  }

  private void scheduleVideoPrefetch(int fromIndex) {
    // An old callback must not cancel the newer current item's speculation.
    if (fromIndex != currentIndex || fromIndex < 0) return;
    int preferred = fromIndex + feedDirection;
    int index = preferred < 0 || preferred >= videos.size() || videos.get(preferred).isGallery()
      ? fromIndex - feedDirection : preferred;
    VideoCacheResource resource = videoCacheLifecycle == null ? null : videoCacheLifecycle.ready();
    if (destroying || !activityResumed || authorOverlay != null || currentIndex < 0 || currentIndex >= videos.size() || resource == null) {
      cancelVideoPrefetch();
      return;
    }
    ShortVideoItem item = index < 0 || index >= videos.size() ? null : videos.get(index);
    String url = item == null || item.isGallery() || item.streamUrl.isEmpty() || item.id.isEmpty()
      ? "" : playbackFallback.playbackUrl(item);
    if (url.isEmpty()) {
      // No next candidate. Leave the selected page's in-flight read alone.
      if (videoPrefetchIndex >= 0) cancelVideoPrefetch();
      return;
    }
    Uri mediaUri = cachedMediaUri(url);
    // Large, non-fast-start MP4s need a small index after mdat. Reserve
    // space inside the same prefetch budget, never on top of it.
    long fileSize = url.equals(item.streamUrl) ? item.sizeBytes : 0;
    long headBytes = fileSize > NEXT_VIDEO_PREFETCH_BYTES
      ? NEXT_VIDEO_PREFETCH_BYTES - NativeShortVideoMp4Index.MAX_TAIL_BYTES : NEXT_VIDEO_PREFETCH_BYTES;
    DataSpec dataSpec = new DataSpec.Builder()
      .setUri(mediaUri)
      .setLength(headBytes)
      .setFlags(DataSpec.FLAG_ALLOW_CACHE_FRAGMENTATION | DataSpec.FLAG_MIGHT_NOT_USE_FULL_NETWORK_SPEED)
      .build();
    String cacheKey = CacheKeyFactory.DEFAULT.buildCacheKey(dataSpec);
    String owner = videoPrefetchGeneration + ":" + currentIndex + ":" + videos.get(currentIndex).id + ":" + index + ":" + item.id + ":" + url;
    // A very fast second flick may expose this page before the delayed
    // neighbor layout pass. Queue its existing poster alongside the bytes.
    if (!owner.equals(videoPrefetchOwner) && !item.coverUrl.isEmpty()) bindFrame(index);
    videoPrefetchIndex = index;
    videoPrefetchOwner = owner;
    SimpleCache cache = resource.cache;
    CacheDataSource.Factory factory = resource.factory;
    videoPrefetch.offer(owner, cacheKey, () -> !destroying && activityResumed && owner.equals(videoPrefetchOwner), lease -> {
      long startedAtMs = SystemClock.elapsedRealtime();
      try {
        if (!lease.isCurrent()) return;
        long contentLength = ContentMetadata.getContentLength(cache.getContentMetadata(cacheKey));
        long targetBytes = contentLength < 0 ? headBytes : Math.min(headBytes, contentLength);
        long beforeBytes = cache.getCachedBytes(cacheKey, 0, headBytes);
        class Prefix implements CacheWriter.ProgressListener {
          long tail = -1;
          @Override public void onProgress(long length, long bytesCached, long added) {
            long prefix = 2L * 1024L * 1024L;
            if (tail >= 0 || bytesCached < prefix
              || cache.getCachedBytes(cacheKey, 0, prefix) < prefix) return;
            lease.prefixCommitted();
            if (!lease.isCurrent()) { tail = 0; return; }
            tail = NativeShortVideoMp4Index.find(cache, dataSpec, fileSize);
            // Fast-start MP4s can render from the first committed fragment.
            // Otherwise finish the index before the decoder locks that span.
            if (tail == 0) mainHandler.post(() -> onVideoPrefixReady(owner));
          }
        }
        Prefix progress = new Prefix();
        if (beforeBytes < targetBytes) {
          CacheWriter writer = new CacheWriter(factory.createDataSourceForDownloading(), dataSpec,
            new byte[64 * 1024], progress);
          if (!lease.attach(writer::cancel)) return;
          writer.cache();
        }
        if (!lease.isCurrent()) return;
        long afterBytes = cache.getCachedBytes(cacheKey, 0, headBytes);
        progress.onProgress(targetBytes, afterBytes, 0);
        if (progress.tail > 0 && lease.isCurrent()) {
          long size = fileSize - progress.tail;
          if (cache.getCachedBytes(cacheKey, progress.tail, size) < size) {
            DataSpec tail = dataSpec.buildUpon().setPosition(progress.tail).setLength(size).build();
            CacheWriter indexWriter = new CacheWriter(factory.createDataSourceForDownloading(), tail, new byte[64 * 1024], null);
            if (!lease.attach(indexWriter::cancel)) return;
            indexWriter.cache();
          }
        }
        if (!lease.isCurrent()) return;
        if (afterBytes > 0 && progress.tail != 0) mainHandler.post(() -> onVideoPrefixReady(owner));
        Log.i(TAG, (beforeBytes >= targetBytes ? "prefetch hit " : "prefetch ready ") + index
          + " added=" + Math.max(0, afterBytes - beforeBytes)
          + " bytes=" + afterBytes
          + " in=" + (SystemClock.elapsedRealtime() - startedAtMs) + "ms");
      } catch (Exception error) {
        if (lease.isCurrent()) Log.w(TAG, "prefetch failed " + index + " " + error.getClass().getSimpleName());
      }
    });
  }

  private void cancelVideoPrefetch() {
    selectVideoPrefetch(-1);
  }

  private void selectVideoPrefetch(int index) {
    if (index >= 0 && index == videoPrefetchIndex && !cachedPrefixOwner.equals(videoPrefetchOwner)) {
      videoPrefetch.promote(videoPrefetchOwner);
    } else videoPrefetch.cancel();
    videoPrefetchGeneration++;
    videoPrefetchIndex = -1;
    videoPrefetchOwner = "";
  }

  private void stopVideoPrefetch() {
    videoPrefetchGeneration++;
    videoPrefetchIndex = -1;
    videoPrefetchOwner = "";
    videoPrefetch.close();
  }

  private void onVideoPrefixReady(String owner) {
    if (!owner.equals(videoPrefetchOwner) || destroying) return;
    cachedPrefixOwner = owner;
    int state = pager.getScrollState();
    // A quick second flick can start before IDLE. The outgoing surface can
    // retain its buffer while the decoder primes the page beyond this one.
    // At the end of a feed, avoid resetting the still-visible outgoing page.
    if (state == ViewPager2.SCROLL_STATE_IDLE
      || (state == ViewPager2.SCROLL_STATE_SETTLING && videoPrefetchIndex == currentIndex + feedDirection)
      || (state == ViewPager2.SCROLL_STATE_DRAGGING && dragDestination == videoPrefetchIndex))
      prepareStandby(videoPrefetchIndex);
  }

  private void prepareStandby(int index) {
    if (!allowStandby || !playbackPageVisible() || playbackToolbarOverlay != null
      || currentIndex < 0 || currentIndex >= videos.size() || pager.getCurrentItem() != currentIndex
      || Math.abs(currentIndex - index) != 1) return;
    // A still gallery has no foreground video decoder. It can lend the
    // adjacent page the same head start as a playing video.
    if (!videos.get(currentIndex).isGallery() && (activePlayer == null || activePlayer != playerCache.get(currentIndex))) return;
    if (activePlayer != null && activePlayer.getPlaybackState() != Player.STATE_READY) return;
    if (index < 0 || index >= videos.size() || videos.get(index).isGallery()) {
      if (pager.getScrollState() != ViewPager2.SCROLL_STATE_IDLE) return;
      index = currentIndex - feedDirection;
      if (index < 0 || index >= videos.size() || videos.get(index).isGallery()) { standby.clear(); return; }
    }
    // Follow the last committed direction. On a reversal the opposite page
    // can use its previously viewed bytes without a second network request.
    if (videoPrefetchIndex < 0 || (index == videoPrefetchIndex && !cachedPrefixOwner.equals(videoPrefetchOwner))) return;
    VideoCacheResource resource = videoCacheLifecycle == null ? null : videoCacheLifecycle.ready();
    ShortVideoItem item = videos.get(index);
    ShortVideoHolder holder = attachedHolders.get(index);
    if (resource == null || holder == null || holder.index != index || item.streamUrl.isEmpty()
      || !holder.itemView.isAttachedToWindow() || failedPlayerIndexes.contains(index)) return;
    ensurePlayerViewAt(index);
    standby.prepare(index, item, holder, resource.cache, videoPlaybackDataSourceFactory.upstream());
  }

  private ExoPlayer takeStandby(int index, ShortVideoItem item) {
    int previous = playerIndex(activePlayer);
    ExoPlayer incoming = standby.take(index, item, attachedHolders.get(index));
    if (incoming == null) return null;
    ShortVideoHolder outgoing = attachedHolders.get(previous);
    if (previous >= 0 && previous < videos.size() && outgoing != null && outgoing.galleryVideo.getPlayer() == activePlayer) {
      playerCache.remove(previous);
      standby.park(previous, videos.get(previous), outgoing, activePlayer);
    }
    playerCache.put(index, incoming);
    // A prepared player may never repeat its size/ready callbacks when
    // promoted, since they were delivered before it was the active player.
    VideoSize size = incoming.getVideoSize();
    rememberDecodedVideoSize(index, size.width, size.height);
    if (incoming.getPlaybackState() == Player.STATE_READY) hideStatus();
    return incoming;
  }

  private ExoPlayer preparePlayerAt(int index) {
    if (index < 0 || index >= videos.size()) return null;
    if (videos.get(index).isGallery() || videos.get(index).streamUrl.length() == 0) return null;
    ExoPlayer cachedPlayer = playerCache.get(index);
    if (cachedPlayer != null) {
      cachedPlayer.setRepeatMode(activeRepeatMode());
      ensurePlayerViewAt(index);
      return cachedPlayer;
    }

    ShortVideoItem item = videos.get(index);
    ExoPlayer incoming = takeStandby(index, item);
    if (incoming != null) return incoming;
    if (activePlayer != null && playerCache.containsValue(activePlayer)) {
      int oldIndex = playerIndex(activePlayer);
      PlayerView oldView = oldIndex < 0 ? null : playerViews.remove(oldIndex);
      if (oldIndex >= 0) {
        playerCache.remove(oldIndex);
        failedPlayerIndexes.remove(oldIndex);
        if (oldView != null) oldView.setKeepContentOnPlayerReset(true);
      }
      playerCache.put(index, activePlayer);
      setPlayerMedia(activePlayer, item);
      // Bind the prepared destination surface first, so Media3 can switch
      // outputs directly without tearing down the outgoing surface mid-scroll.
      PlayerView reboundView = ensurePlayerViewAt(index);
      if (oldView != null && oldView != reboundView) oldView.setPlayer(null);
      Log.i(TAG, "reuse " + oldIndex + " -> " + index + " " + item.streamUrl);
      return activePlayer;
    }

    ExoPlayer preparedPlayer = createVideoPlayer();
    playerCache.put(index, preparedPlayer);
    setPlayerMedia(preparedPlayer, item);
    ensurePlayerViewAt(index);
    Log.i(TAG, "prepare " + index + " " + item.streamUrl);
    return preparedPlayer;
  }

  private DataSource.Factory foregroundVideoSource() {
    return new ResolvingDataSource.Factory(videoPlaybackDataSourceFactory, request -> {
      if (request.position == 0) videoPrefetch.awaitForeground(CacheKeyFactory.DEFAULT.buildCacheKey(request));
      return request;
    });
  }

  private ExoPlayer createVideoPlayer() {
    ExoPlayer.Builder playerBuilder = new ExoPlayer.Builder(this)
      .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
      .setHandleAudioBecomingNoisy(true)
      .setLoadControl(new DefaultLoadControl.Builder()
        .setBufferDurationsMs(600, 2000, 100, 220)
        .build());
    playerBuilder.setMediaSourceFactory(new DefaultMediaSourceFactory(foregroundVideoSource()));
    ExoPlayer preparedPlayer = playerBuilder.build();
    preparedPlayer.setRepeatMode(activeRepeatMode());
    preparedPlayer.setVolume(0f);
    preparedPlayer.addListener(new Player.Listener() {
      @Override
      public void onRenderedFirstFrame() {
        int liveIndex = playerIndex(preparedPlayer);
        if (liveIndex < 0 || currentIndex != liveIndex) return;
        long frameDelayMs = liveIndex == pageSelectedIndex && pageSelectedAtMs > 0
          ? SystemClock.elapsedRealtime() - pageSelectedAtMs
          : -1;
        if (pageSelectedAtMs != loggedFramePageSelectedAtMs) {
          loggedFramePageSelectedAtMs = pageSelectedAtMs;
          Log.i(TAG, "frame ready " + liveIndex + " after=" + frameDelayMs + "ms");
        }
        failedPlayerIndexes.remove(liveIndex);
        if (!loggedFirstFrame) {
          loggedFirstFrame = true;
          Log.i(TAG, "first frame in " + (SystemClock.elapsedRealtime() - createdAtMs) + "ms");
        }
        ShortVideoHolder holder = attachedHolders.get(liveIndex);
        if (holder != null) holder.cover.setVisibility(View.GONE);
        hideStatus();
        scheduleVideoPrefetch(liveIndex);
        MediaItem frameMediaItem = preparedPlayer.getCurrentMediaItem();
        mainHandler.post(() -> {
          if (!activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()
            || currentIndex != liveIndex || activePlayer != preparedPlayer || playerCache.get(liveIndex) != preparedPlayer
            || preparedPlayer.getCurrentMediaItem() != frameMediaItem) return;
          preparePlayersAround(liveIndex);
        });
      }

      @Override
      public void onVideoSizeChanged(@NonNull VideoSize videoSize) {
        int liveIndex = playerIndex(preparedPlayer);
        if (liveIndex < 0 || destroying || isFinishing()) return;
        Object callbackOwner = playbackFallback.bindingOwner(preparedPlayer);
        if (callbackOwner == null) return;
        MediaItem callbackMediaItem = preparedPlayer.getCurrentMediaItem();
        mainHandler.post(() -> {
          if (!ownsPlayerCallback(liveIndex, preparedPlayer, callbackOwner, callbackMediaItem)) return;
          rememberDecodedVideoSize(liveIndex, videoSize.width, videoSize.height);
          applyVideoResizeMode(liveIndex, videoSize.width, videoSize.height);
          Log.i(TAG, "video size " + liveIndex + " " + videoSize.width + "x" + videoSize.height
            + " mode=" + (videoFitMode ? "fit" : "crop"));
        });
      }

      @Override
      public void onPlaybackStateChanged(int playbackState) {
        refreshScreenAwake();
        int liveIndex = playerIndex(preparedPlayer);
        if (liveIndex < 0 || destroying || isFinishing()) return;
        Object callbackOwner = playbackFallback.bindingOwner(preparedPlayer);
        if (callbackOwner == null) return;
        MediaItem callbackMediaItem = preparedPlayer.getCurrentMediaItem();
        if (playbackState == Player.STATE_ENDED && currentIndex == liveIndex && autoNext) {
          mainHandler.post(() -> {
            if (ownsPlayerCallback(liveIndex, preparedPlayer, callbackOwner, callbackMediaItem)) advanceAfterEnded(liveIndex);
          });
          return;
        }
        if (playbackState != Player.STATE_READY) return;
        failedPlayerIndexes.remove(liveIndex);
        if (currentIndex == liveIndex) hideStatus();
        mainHandler.post(() -> {
          if (ownsPlayerCallback(liveIndex, preparedPlayer, callbackOwner, callbackMediaItem)) syncPlayIndicator(liveIndex, preparedPlayer);
        });
      }

      @Override
      public void onPlayWhenReadyChanged(boolean requested, int reason) { refreshScreenAwake(); }
      @Override public void onPlaybackSuppressionReasonChanged(int reason) { refreshScreenAwake(); }
      @Override
      public void onIsPlayingChanged(boolean isPlaying) {
        refreshScreenAwake();
        int liveIndex = playerIndex(preparedPlayer);
        if (liveIndex < 0 || destroying || isFinishing()) return;
        Object callbackOwner = playbackFallback.bindingOwner(preparedPlayer);
        if (callbackOwner == null) return;
        MediaItem callbackMediaItem = preparedPlayer.getCurrentMediaItem();
        mainHandler.post(() -> {
          if (ownsPlayerCallback(liveIndex, preparedPlayer, callbackOwner, callbackMediaItem)) syncPlayIndicator(liveIndex, preparedPlayer);
        });
      }

      @Override
      public void onPlayerError(@NonNull PlaybackException error) {
        refreshScreenAwake();
        int liveIndex = playerIndex(preparedPlayer);
        if (liveIndex < 0 || destroying || isFinishing()) return;
        Object callbackOwner = playbackFallback.bindingOwner(preparedPlayer);
        if (callbackOwner == null) return;
        MediaItem callbackMediaItem = preparedPlayer.getCurrentMediaItem();
        mainHandler.post(() -> {
          if (ownsPlayerCallback(liveIndex, preparedPlayer, callbackOwner, callbackMediaItem)) handlePlaybackError(liveIndex, preparedPlayer, error);
        });
      }
    });
    return preparedPlayer;
  }

  private boolean ownsPlayerCallback(int index, ExoPlayer player, Object owner, MediaItem mediaItem) {
    return !destroying && !isFinishing() && index >= 0 && index < videos.size()
      && playerCache.get(index) == player && playbackFallback.isBound(player, owner)
      && player.getCurrentMediaItem() == mediaItem;
  }

  private void setPlayerMedia(ExoPlayer player, ShortVideoItem item) {
    player.setRepeatMode(activeRepeatMode());
    player.setVolume(0f);
    Uri mediaUri = playbackFallback.mediaUri(player, item);
    player.setMediaItem(MediaItem.fromUri(mediaUri));
    player.prepare();
  }

  private ExoPlayer ensureGallerySegmentPlayer() {
    if (gallerySegmentPlayer != null) return gallerySegmentPlayer;
    ExoPlayer.Builder builder = new ExoPlayer.Builder(this)
      .setHandleAudioBecomingNoisy(true)
      .setLoadControl(new DefaultLoadControl.Builder()
        .setBufferDurationsMs(600, 2000, 100, 220)
        .build());
    builder.setMediaSourceFactory(new DefaultMediaSourceFactory(videoPlaybackDataSourceFactory));
    ExoPlayer player = builder.build();
    player.setRepeatMode(Player.REPEAT_MODE_OFF);
    player.setVolume(0f);
    player.addListener(new Player.Listener() {
      @Override
      public void onRenderedFirstFrame() {
        GallerySegmentCallback owner = captureGallerySegmentCallback(player);
        if (owner == null) return;
        gallerySegmentRenderedSource = owner.source;
        mainHandler.post(() -> {
          if (!owner.owns() || player.getPlayerError() != null) return;
          boolean retrying = gallerySegmentRetryOwner != null && gallerySegmentRetryOwner.owns();
          boolean ownedRetryStatus = retrying && statusGeneration == gallerySegmentRetryStatusGeneration;
          owner.holder.cover.setVisibility(View.GONE);
          owner.holder.galleryVideo.setVisibility(View.VISIBLE);
          if (!retrying || ownedRetryStatus) hideStatus();
          if (retrying) clearGallerySegmentRetryStatus();
          Log.i(TAG, "gallery video frame " + owner.feedIndex + " " + (owner.mediaIndex + 1));
        });
      }

      @Override
      public void onVideoSizeChanged(@NonNull VideoSize videoSize) {
        GallerySegmentCallback owner = captureGallerySegmentCallback(player);
        if (owner == null) return;
        mainHandler.post(() -> {
          if (owner.owns()) owner.holder.galleryVideo.setResizeMode(activeVideoResizeMode());
        });
      }

      @Override
      public void onPlaybackStateChanged(int playbackState) {
        refreshScreenAwake();
        GallerySegmentCallback owner = captureGallerySegmentCallback(player);
        if (owner == null) return;
        if (playbackState == Player.STATE_ENDED) {
          mainHandler.post(() -> {
            if (owner.owns() && player.getPlaybackState() == Player.STATE_ENDED) advanceGallerySequence(owner.feedIndex, owner.mediaIndex, "video");
          });
          return;
        }
        if (playbackState == Player.STATE_READY) {
          mainHandler.post(() -> { if (owner.owns()) syncPlayIndicator(owner.feedIndex, player); });
        }
      }

      @Override
      public void onPlayWhenReadyChanged(boolean requested, int reason) { refreshScreenAwake(); }
      @Override public void onPlaybackSuppressionReasonChanged(int reason) { refreshScreenAwake(); }
      @Override
      public void onIsPlayingChanged(boolean isPlaying) {
        refreshScreenAwake();
        GallerySegmentCallback owner = captureGallerySegmentCallback(player);
        if (owner != null) mainHandler.post(() -> { if (owner.owns()) syncPlayIndicator(owner.feedIndex, player); });
      }

      @Override
      public void onPlayerError(@NonNull PlaybackException error) {
        refreshScreenAwake();
        GallerySegmentCallback owner = captureGallerySegmentCallback(player);
        if (owner == null) return;
        if (owner.owns()) cancelStageGestures();
        mainHandler.post(() -> {
          if (!owner.owns()) return;
          clearGallerySegmentRetryStatus();
          gallerySegmentRenderedSource = null;
          owner.holder.cover.setVisibility(View.VISIBLE);
          showStatus("图文中的视频播放失败，点一下重试");
          Log.w(TAG, "gallery video error " + owner.feedIndex + " " + error.getErrorCodeName());
        });
      }
    });
    gallerySegmentPlayer = player;
    return player;
  }

  private final class GallerySegmentCallback {
    final ExoPlayer player;
    final ShortVideoHolder holder;
    final ShortVideoItem item;
    final GalleryMedia media;
    final MediaItem source;
    final int feedIndex, mediaIndex;
    final long generation;

    GallerySegmentCallback(ExoPlayer player, ShortVideoHolder holder, ShortVideoItem item, GalleryMedia media, MediaItem source) {
      this.player = player; this.holder = holder; this.item = item; this.media = media; this.source = source;
      feedIndex = gallerySegmentFeedIndex; mediaIndex = gallerySegmentMediaIndex; generation = gallerySegmentGeneration;
    }

    boolean owns() {
      return !destroying && !isFinishing() && generation == gallerySegmentGeneration && player == gallerySegmentPlayer
        && player == activePlayer && currentIndex == feedIndex && pager.getCurrentItem() == feedIndex
        && gallerySegmentFeedIndex == feedIndex && gallerySegmentMediaIndex == mediaIndex && gallerySegmentView == holder.galleryVideo
        && isBoundGallery(holder, item) && holder.galleryIndex == mediaIndex && galleryMediaAt(item, mediaIndex) == media
        && media.url.equals(gallerySegmentUrl) && player.getCurrentMediaItem() == source;
    }
  }

  private GallerySegmentCallback captureGallerySegmentCallback(ExoPlayer player) {
    int feedIndex = gallerySegmentFeedIndex, mediaIndex = gallerySegmentMediaIndex;
    if (destroying || isFinishing() || player == null || player != gallerySegmentPlayer || player != activePlayer
      || feedIndex < 0 || feedIndex >= videos.size()) return null;
    ShortVideoHolder holder = attachedHolders.get(feedIndex);
    ShortVideoItem item = videos.get(feedIndex);
    GalleryMedia media = galleryMediaAt(item, mediaIndex);
    if (!isBoundGallery(holder, item) || holder.galleryIndex != mediaIndex || media == null || !media.isVideo()
      || !media.url.equals(gallerySegmentUrl)) return null;
    MediaItem source = player.getCurrentMediaItem();
    return source == null ? null : new GallerySegmentCallback(player, holder, item, media, source);
  }

  private boolean retryGallerySegmentPlayback() {
    ExoPlayer player = gallerySegmentPlayer;
    if (player == null || activePlayer != player) return false;
    if (destroying || isFinishing()) return true;
    if (player.getPlayerError() == null) return false;
    GallerySegmentCallback owner = captureGallerySegmentCallback(player);
    if (owner == null || !owner.owns() || !activityResumed || authorOverlay != null || commentsOpen()
      || feedSearchOpen() || playbackToolbarOverlay != null) return true;
    long position = Math.max(0L, player.getCurrentPosition());
    long audioGeneration = feedPlayback.audioInterruptionGeneration();
    cancelStageGestures();
    gallerySegmentGeneration++;
    gallerySegmentRenderedSource = null;
    gallerySegmentRetryOwner = captureGallerySegmentCallback(player);
    GallerySegmentCallback attempt = gallerySegmentRetryOwner;
    owner.holder.cover.setVisibility(View.VISIBLE);
    showStatus("正在重试播放");
    gallerySegmentRetryStatusGeneration = statusGeneration;
    player.prepare();
    if (attempt == null || !attempt.owns()) {
      if (gallerySegmentRetryOwner == attempt) clearGallerySegmentRetryStatus();
      return true;
    }
    if (position > 0L) player.seekTo(position);
    if (!feedPlayback.restoreOverlayPlayback(player, false, owner.item.id, audioGeneration, true)) {
      player.pause();
      return true;
    }
    feedPlayback.requestExplicitPlayback();
    player.play();
    startProgressUpdates();
    screenAwakeRetryGeneration++;
    syncPlayIndicator(owner.feedIndex, player);
    return true;
  }

  private void clearGallerySegmentRetryStatus() {
    gallerySegmentRetryOwner = null;
    gallerySegmentRetryStatusGeneration = -1;
  }

  private boolean restoreGallerySegmentFailureStatus() {
    if (!activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()
      || playbackToolbarOverlay != null) return false;
    GallerySegmentCallback owner = captureGallerySegmentCallback(gallerySegmentPlayer);
    if (owner == null || !owner.owns()) return false;
    if (owner.player.getPlayerError() != null) {
      clearGallerySegmentRetryStatus();
      showStatus("图文中的视频播放失败，点一下重试");
      return true;
    }
    if (gallerySegmentRetryOwner == null || !gallerySegmentRetryOwner.owns()) return false;
    showStatus("正在重试播放");
    gallerySegmentRetryStatusGeneration = statusGeneration;
    return true;
  }

  private void playGallerySegment(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex) {
    if (!isBoundGallery(holder, item) || holder.index != currentIndex) return;
    GalleryMedia media = galleryMediaAt(item, mediaIndex);
    if (holder == null || media == null || !media.isVideo()) return;
    ExoPlayer player = ensureGallerySegmentPlayer();
    boolean selectedNewMedia = gallerySegmentFeedIndex != holder.index || gallerySegmentMediaIndex != mediaIndex
      || !item.id.equals(gallerySegmentItemId);
    boolean sourceChanged = !media.url.equals(gallerySegmentUrl);
    boolean sameRole = !selectedNewMedia && !sourceChanged;
    GallerySegmentCallback retry = gallerySegmentRetryOwner;
    boolean carryRetry = sameRole && retry != null && retry.player == player && retry.item == item && retry.media == media
      && retry.generation == gallerySegmentGeneration && retry.source == player.getCurrentMediaItem();
    if (!sameRole) clearGallerySegmentRetryStatus();
    if (gallerySegmentFeedIndex != holder.index || gallerySegmentMediaIndex != mediaIndex
      || gallerySegmentView != holder.galleryVideo || !media.url.equals(gallerySegmentUrl)) gallerySegmentGeneration++;
    if (gallerySegmentView != holder.galleryVideo) {
      if (gallerySegmentView != null) gallerySegmentView.setPlayer(null);
      gallerySegmentView = holder.galleryVideo;
      gallerySegmentView.setKeepContentOnPlayerReset(false);
      gallerySegmentView.setPlayer(player);
    }
    gallerySegmentFeedIndex = holder.index;
    gallerySegmentMediaIndex = mediaIndex;
    gallerySegmentItemId = item.id;
    holder.galleryVideo.setResizeMode(activeVideoResizeMode());
    holder.galleryVideo.setVisibility(View.VISIBLE);
    holder.cover.setVisibility(View.VISIBLE);
    if (sourceChanged || (selectedNewMedia && player.getPlayerError() != null)) {
      clearGallerySegmentRetryStatus();
      gallerySegmentGeneration++;
      gallerySegmentRenderedSource = null;
      gallerySegmentUrl = media.url;
      player.stop();
      player.clearMediaItems();
      player.setMediaItem(MediaItem.fromUri(cachedMediaUri(media.url)));
      player.prepare();
    }
    if (player.getPlayerError() == null && player.getCurrentMediaItem() == gallerySegmentRenderedSource && gallerySegmentRenderedSource != null) {
      holder.cover.setVisibility(View.GONE);
    }
    player.setRepeatMode(item.isSingleLivePhoto() && !autoNext ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
    player.setVolume(0f);
    activePlayer = player;
    if (carryRetry) gallerySegmentRetryOwner = captureGallerySegmentCallback(player);
    Runnable start = () -> feedPlayback.start(player, false, item.id,
      activityResumed && authorOverlay == null && !commentsOpen() && !feedSearchOpen() && !isFinishing());
    if (sameRole) feedPlayback.bindPreservingPause(player, null, start);
    else start.run();
    long soundPosition = gallerySoundPlayer == null ? -1 : gallerySoundPlayer.getCurrentPosition();
    boolean soundPlaying = gallerySoundPlayer != null && gallerySoundPlayer.isPlaying();
    Log.i(TAG, "gallery video play " + holder.index + " " + (mediaIndex + 1) + "/" + item.galleryItems.size()
      + " segmentVolume=0 soundPlaying=" + soundPlaying + " soundPosition=" + soundPosition);
  }
  private void stopGallerySegmentPlayback(@Nullable ShortVideoHolder holder, boolean release) {
    boolean leavingPage = release && holder == null && gallerySegmentView != null
      && gallerySegmentFeedIndex != currentIndex && gallerySegmentRenderedSource != null;
    if (leavingPage) gallerySegmentView.setKeepContentOnPlayerReset(true);
    clearGallerySegmentRetryStatus();
    gallerySegmentGeneration++;
    gallerySegmentRenderedSource = null;
    ExoPlayer player = gallerySegmentPlayer;
    if (player != null) {
      try {
        player.pause();
        player.setVolume(0f);
        if (release && !leavingPage) {
          player.clearVideoSurface();
          player.stop();
          player.clearMediaItems();
        }
      } catch (Exception ignored) {}
    }
    if (gallerySegmentView != null) {
      gallerySegmentView.setPlayer(null);
      if (!leavingPage) gallerySegmentView.setVisibility(View.GONE);
    }
    if (holder != null) holder.galleryVideo.setVisibility(View.GONE);
    if (activePlayer == player) activePlayer = null;
    gallerySegmentView = null;
    gallerySegmentFeedIndex = -1;
    gallerySegmentMediaIndex = -1;
    gallerySegmentUrl = "";
    gallerySegmentItemId = "";
    if (release && player != null) {
      if (leavingPage) releaseVideoAfterSwipe(player);
      else player.release();
      gallerySegmentPlayer = null;
    }
  }

  private void playGallerySound(int feedIndex, ShortVideoItem item) {
    if (feedIndex < 0 || feedIndex >= videos.size() || currentIndex != feedIndex
      || videos.get(feedIndex) != item || pager.getCurrentItem() != feedIndex) return;
    if (item == null || !item.sound.isPlayable()) {
      releaseGallerySoundPlayer();
      return;
    }
    if (gallerySoundPlayer == null) {
      ExoPlayer.Builder builder = new ExoPlayer.Builder(this)
        .setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true)
        .setHandleAudioBecomingNoisy(true)
        .setLoadControl(new DefaultLoadControl.Builder()
          .setBufferDurationsMs(900, 5000, 180, 320)
          .build());
      builder.setMediaSourceFactory(new DefaultMediaSourceFactory(videoPlaybackDataSourceFactory));
      ExoPlayer player = builder.build();
      player.setRepeatMode(Player.REPEAT_MODE_ONE);
      player.setVolume(0f);
      player.addListener(new Player.Listener() {
        @Override public void onIsPlayingChanged(boolean playing) { refreshScreenAwake(); }
        @Override public void onPlayWhenReadyChanged(boolean requested, int reason) { refreshScreenAwake(); }
        @Override public void onPlaybackSuppressionReasonChanged(int reason) { refreshScreenAwake(); }
        @Override
        public void onPlaybackStateChanged(int playbackState) {
          refreshScreenAwake();
          if (playbackState != Player.STATE_READY) return;
          GallerySoundCallback owner = captureGallerySoundCallback(player);
          if (owner == null) return;
          mainHandler.post(() -> {
            if (!owner.owns()) return;
            Log.i(TAG, "gallery sound ready " + owner.feedIndex + " volume=" + player.getVolume());
            refreshVisibleRails();
          });
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
          refreshScreenAwake();
          GallerySoundCallback owner = captureGallerySoundCallback(player);
          if (owner == null) return;
          mainHandler.post(() -> {
            if (!owner.owns()) return;
            Log.w(TAG, "gallery sound error " + owner.feedIndex + " " + error.getErrorCodeName());
            showTransientStatus("配乐不可用，可继续看图或点配乐重试");
            refreshVisibleRails();
          });
        }
      });
      gallerySoundPlayer = player;
    }
    boolean selectedNewWork = gallerySoundFeedIndex != feedIndex;
    if (selectedNewWork || !item.sound.previewUrl.equals(gallerySoundUrl)) gallerySoundGeneration++;
    gallerySoundFeedIndex = feedIndex;
    ExoPlayer player = gallerySoundPlayer;
    if (!item.sound.previewUrl.equals(gallerySoundUrl) || (selectedNewWork && player.getPlayerError() != null)) {
      gallerySoundGeneration++;
      gallerySoundUrl = item.sound.previewUrl;
      player.stop();
      player.clearMediaItems();
      player.setMediaItem(MediaItem.fromUri(Uri.parse(item.sound.previewUrl)));
      player.prepare();
    }
    player.setRepeatMode(Player.REPEAT_MODE_ONE);
    player.setVolume(activeVolume());
    feedPlayback.start(player, true, item.id, activityResumed && authorOverlay == null && !commentsOpen() && !feedSearchOpen() && !isFinishing());
    refreshScreenAwake();
    Log.i(TAG, "gallery sound play " + feedIndex + " " + item.sound.title + " source=" + item.sound.previewSource);
  }

  private void releaseGallerySoundPlayer() {
    gallerySoundGeneration++;
    ExoPlayer player = gallerySoundPlayer;
    gallerySoundPlayer = null;
    gallerySoundFeedIndex = -1;
    gallerySoundUrl = "";
    if (player == null) return;
    try {
      player.stop();
      player.clearMediaItems();
    } catch (Exception ignored) {}
    player.release();
  }

  private final class GallerySoundCallback {
    final ExoPlayer player;
    final ShortVideoItem item;
    final ShortVideoHolder holder;
    final MediaItem source;
    final int feedIndex;
    final long generation;

    GallerySoundCallback(ExoPlayer player, ShortVideoItem item, ShortVideoHolder holder, MediaItem source) {
      this.player = player; this.item = item; this.holder = holder; this.source = source;
      feedIndex = gallerySoundFeedIndex; generation = gallerySoundGeneration;
    }

    boolean owns() {
      return !destroying && !isFinishing() && generation == gallerySoundGeneration && player == gallerySoundPlayer
        && currentIndex == feedIndex && pager.getCurrentItem() == feedIndex && gallerySoundFeedIndex == feedIndex
        && feedIndex >= 0 && feedIndex < videos.size() && videos.get(feedIndex) == item && item.isGallery()
        && attachedHolders.get(feedIndex) == holder && holder.index == feedIndex
        && item.sound.isPlayable() && item.sound.previewUrl.equals(gallerySoundUrl) && player.getCurrentMediaItem() == source;
    }
  }

  private GallerySoundCallback captureGallerySoundCallback(ExoPlayer player) {
    int feedIndex = gallerySoundFeedIndex;
    if (destroying || isFinishing() || player == null || player != gallerySoundPlayer || feedIndex < 0 || feedIndex >= videos.size()) return null;
    ShortVideoItem item = videos.get(feedIndex);
    ShortVideoHolder holder = attachedHolders.get(feedIndex);
    if (holder == null || holder.index != feedIndex) return null;
    if (!item.isGallery() || !item.sound.isPlayable() || !item.sound.previewUrl.equals(gallerySoundUrl)) return null;
    MediaItem source = player.getCurrentMediaItem();
    return source == null ? null : new GallerySoundCallback(player, item, holder, source);
  }

  private boolean isGallerySoundFailed(ShortVideoItem item) {
    GallerySoundCallback owner = captureGallerySoundCallback(gallerySoundPlayer);
    return owner != null && owner.item == item && owner.owns() && owner.player.getPlayerError() != null;
  }

  private boolean retryGallerySoundPlayback(GallerySoundCallback owner) {
    if (owner == null || !owner.owns() || !activityResumed || authorOverlay != null || commentsOpen()
      || feedSearchOpen() || playbackToolbarOverlay != null || owner.player.getPlayerError() == null) return false;
    ExoPlayer player = owner.player;
    long position = Math.max(0L, player.getCurrentPosition());
    long audioGeneration = feedPlayback.audioInterruptionGeneration();
    gallerySoundGeneration++;
    GallerySoundCallback attempt = captureGallerySoundCallback(player);
    showTransientStatus("正在重试配乐");
    player.prepare();
    if (attempt == null || !attempt.owns()) return true;
    if (position > 0L) player.seekTo(position);
    if (!feedPlayback.restoreOverlayPlayback(player, true, owner.item.id, audioGeneration, true)) {
      player.pause();
      return true;
    }
    feedPlayback.requestExplicitPlayback();
    player.play();
    screenAwakeRetryGeneration++;
    refreshScreenAwake();
    resumeGalleryAutoAdvanceIfNeeded();
    refreshVisibleRails();
    return true;
  }

  private void handleGallerySoundAction(ShortVideoItem item, GallerySoundCallback owner) {
    if (owner == null || owner.item != item || !owner.owns() || !activityResumed || authorOverlay != null
      || commentsOpen() || feedSearchOpen() || playbackToolbarOverlay != null) return;
    if (owner.player.getPlayerError() != null) {
      if (muted) {
        muted = false;
        writeControlPreference(PREF_MUTED, false);
        applyPlaybackControlState();
      }
      retryGallerySoundPlayback(owner);
    } else toggleMuted();
  }

  private int playerIndex(ExoPlayer player) {
    for (Map.Entry<Integer, ExoPlayer> entry : playerCache.entrySet()) {
      if (entry.getValue() == player) return entry.getKey();
    }
    return -1;
  }

  private boolean canAdvanceAfterEnded(int index) {
    return !hasOwnedProgressSeek() && activityResumed && !destroying && !isFinishing() && authorOverlay == null && !commentsOpen() && !feedSearchOpen()
      && autoNext && currentIndex == index && activePlayer != null && activePlayer.getPlaybackState() == Player.STATE_ENDED
      && pager.getCurrentItem() == index
      && feedPlayback.allowsAutomaticPlayback(activePlayer);
  }

  private void advanceAfterEnded(int index) {
    if (!canAdvanceAfterEnded(index)) return;
    if (index + 1 < videos.size()) {
      pager.setCurrentItem(index + 1, true);
      return;
    }
    if (hasMoreVideos && pendingFeedUrl != null && pendingFeedUrl.trim().length() > 0) {
      feedPaging.markPendingAutoAdvance(index);
      showStatus("正在加载下一条");
      loadMoreIfNeeded(index);
      return;
    }
    ExoPlayer player = playerCache.get(index);
    if (player != null) {
      player.seekTo(0);
      player.play();
    }
  }

  private static final class FailedVideoRetry {
    final int index;
    final ShortVideoItem item;
    final long position;

    FailedVideoRetry(int index, ShortVideoItem item, long position) {
      this.index = index; this.item = item; this.position = position;
    }
  }

  private void handlePlaybackError(int index, ExoPlayer player, PlaybackException error) {
    if (index < 0 || index >= videos.size() || videos.get(index).isGallery()) return;
    if (playerCache.get(index) != player && activePlayer != player) return;
    cancelVideoPrefetch();
    if (playbackFallback.handle(player, videos.get(index), error, () -> NativeShortVideoPlaybackFallback.shouldResume(
      activityResumed && !destroying && !isFinishing(),
      authorOverlay == null && !commentsOpen() && !feedSearchOpen(),
      currentIndex == index && activePlayer == player && playerCache.get(index) == player,
      player
    ))) {
      scheduleVideoPrefetch(currentIndex);
      failedPlayerIndexes.remove(index);
      if (currentIndex == index) showStatus(playbackFallback.status());
      return;
    }
    if (playerCache.get(index) == player) {
      if (currentIndex == index && activePlayer == player) {
        failedVideoRetry = new FailedVideoRetry(index, videos.get(index), Math.max(0L, player.getCurrentPosition()));
      }
      playerCache.remove(index);
      if (activePlayer == player) activePlayer = null;
      PlayerView view = playerViews.get(index);
      if (view != null) view.setPlayer(null);
      playbackFallback.releasePlayerResources(player);
    }
    failedPlayerIndexes.add(index);
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder != null) holder.cover.setVisibility(View.VISIBLE);
    if (currentIndex == index) {
      stopProgressUpdates();
      updateActiveProgress();
      showStatus("播放失败，点一下重试");
    }
    Log.w(TAG, "playback error " + index + " " + error.getErrorCodeName());
  }

  private boolean ownsVideoRetry(int index, ShortVideoItem item, ShortVideoHolder holder) {
    return activityResumed && !destroying && !isFinishing() && authorOverlay == null
      && !commentsOpen() && !feedSearchOpen() && index == currentIndex && pager.getCurrentItem() == index
      && index >= 0 && index < videos.size() && videos.get(index) == item && !item.isGallery()
      && holder != null && holder.index == index && attachedHolders.get(index) == holder;
  }

  private void retryPlaybackAt(int index) {
    if (index < 0 || index >= videos.size()) return;
    ShortVideoItem item = videos.get(index);
    ShortVideoHolder holder = attachedHolders.get(index);
    if (!ownsVideoRetry(index, item, holder)) return;
    ExoPlayer previous = playerCache.get(index);
    long position = previous != null && previous == activePlayer ? Math.max(0L, previous.getCurrentPosition())
      : failedVideoRetry != null && failedVideoRetry.index == index && failedVideoRetry.item == item
        ? failedVideoRetry.position : 0L;
    playbackFallback.resetRetryBudget(item);
    failedPlayerIndexes.remove(index);
    showStatus("正在重试播放");
    releasePlayerAt(index);
    ExoPlayer player = preparePlayerAt(index);
    if (player == null || !ownsVideoRetry(index, item, holder) || playerCache.get(index) != player) return;
    // An explicit retry supersedes an older lifecycle/author pause snapshot.
    // Seeking also at zero preserves a newer rewind instead of an older position.
    feedPlayback.restore(null);
    player.seekTo(position);
    feedPlayback.requestExplicitPlayback();
    screenAwakeRetryGeneration++;
    failedVideoRetry = null;
    playAt(index);
  }

  private void releasePlayerAt(int index) {
    ExoPlayer player = playerCache.remove(index);
    failedPlayerIndexes.remove(index);
    PlayerView view = playerViews.remove(index);
    if (view != null) view.setPlayer(null);
    if (player != null) {
      if (player == activePlayer) activePlayer = null;
      playbackFallback.releasePlayerResources(player);
    }
  }

  @Nullable
  private PlayerView ensurePlayerViewAt(int index) {
    if (index < 0 || index >= videos.size()) return null;
    if (videos.get(index).isGallery()) return null;
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder == null || holder.index != index) return null;
    // Gallery clips and ordinary videos never share a page simultaneously.
    // Keep the one SurfaceView inflated by the holder for its entire lifetime.
    PlayerView view = holder.galleryVideo;
    ExoPlayer player = playerCache.get(index);
    if (player == null) player = standby.playerFor(index, videos.get(index), holder);
    if (playerViews.get(index) == view && view.getPlayer() == player) return view;
    PlayerView previous = playerViews.put(index, view);
    view.setResizeMode(activeVideoResizeMode());
    view.setVisibility(View.VISIBLE);
    if (view.getPlayer() != player) view.setPlayer(player);
    if (previous != null && previous != view) previous.setPlayer(null);
    holder.cover.setScaleType(videoFitMode ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
    return view;
  }

  private void rememberDecodedVideoSize(int index, int width, int height) {
    if (index < 0 || index >= videos.size() || width <= 0 || height <= 0) return;
    String key = videoInteractionKey(videos.get(index));
    if (key.length() > 0) decodedVideoSizes.put(key, new int[] { width, height });
  }

  private int[] resolvedVideoSize(int index) {
    if (index < 0 || index >= videos.size()) return new int[] { 0, 0 };
    ShortVideoItem item = videos.get(index);
    String key = videoInteractionKey(item);
    int[] decoded = key.length() == 0 ? null : decodedVideoSizes.get(key);
    if (decoded != null && decoded.length >= 2 && decoded[0] > 0 && decoded[1] > 0) {
      return decoded;
    }
    return new int[] { item.width, item.height };
  }

  private void applyVideoResizeMode(int index, int width, int height) {
    if (index < 0 || index >= videos.size()) return;
    PlayerView view = playerViews.get(index);
    if (view != null) view.setResizeMode(activeVideoResizeMode());
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder != null) {
      holder.stage.setBackgroundColor(Color.BLACK);
      holder.cover.setScaleType(videoFitMode ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
      holder.videoBackdrop.setVisibility(View.GONE);
    }
  }

  private int activeVideoResizeMode() {
    return videoFitMode
      ? AspectRatioFrameLayout.RESIZE_MODE_FIT
      : AspectRatioFrameLayout.RESIZE_MODE_ZOOM;
  }

  private void applyVideoFitModeToPlayers() {
    for (Integer index : new ArrayList<>(playerViews.keySet())) {
      int[] dimensions = resolvedVideoSize(index);
      applyVideoResizeMode(index, dimensions[0], dimensions[1]);
    }
    if (gallerySegmentView != null) gallerySegmentView.setResizeMode(activeVideoResizeMode());
    for (ShortVideoHolder holder : attachedHolders.values()) {
      if (holder.index < 0 || holder.index >= videos.size()) continue;
      ShortVideoItem item = videos.get(holder.index);
      GalleryMedia media = item.isGallery() ? galleryMediaAt(item, holder.galleryIndex) : null;
      if (media != null && media.isVideo()) {
        holder.cover.setScaleType(videoFitMode ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
        holder.galleryVideo.setResizeMode(activeVideoResizeMode());
      }
    }
  }

  private void preparePlayersAround(int index) {
    loadMoreIfNeeded(index);
    preparePlayerAt(index);
    scheduleVideoPrefetch(index);
    releaseDistantPlayers(index);
  }

  private void runNeighborsDuringDrag(int index) {
    if (!activityResumed || authorOverlay != null) return;
    for (int other : new int[] {index - 1, index + 1}) {
      ShortVideoHolder holder = attachedHolders.get(other);
      if (holder == null || holder.cover.getDrawable() == null) bindFrame(other);
    }
  }

  private void pauseInactivePlayers(int activeIndex) {
    for (Map.Entry<Integer, ExoPlayer> entry : playerCache.entrySet()) {
      if (entry.getKey() == activeIndex) continue;
      ExoPlayer cachedPlayer = entry.getValue();
      if (cachedPlayer == activePlayer) continue;
      cachedPlayer.pause();
      cachedPlayer.setVolume(0f);
    }
    dragDestination = -1;
    if (activeIndex < 0 || activeIndex >= videos.size()) standby.clear();
    else prepareStandby(activeIndex + feedDirection);
  }

  private void releaseVideoAfterSwipe(ExoPlayer player) {
    if (playbackPageVisible() && pager != null && pager.getScrollState() == ViewPager2.SCROLL_STATE_SETTLING)
      standby.retire(player);
    else playbackFallback.releasePlayerResources(player);
  }

  private void releaseDistantPlayers(int centerIndex) {
    List<Integer> keys = new ArrayList<>(playerCache.keySet());
    for (int key : keys) {
      if (key == centerIndex) continue;
      ExoPlayer stalePlayer = playerCache.remove(key);
      failedPlayerIndexes.remove(key);
      if (stalePlayer == null) continue;
      if (stalePlayer == activePlayer) {
        activePlayer = null;
      }
      PlayerView staleView = playerViews.remove(key);
      if (staleView != null) {
        // A transition to a gallery can still show part of this page.
        staleView.setKeepContentOnPlayerReset(true);
        staleView.setPlayer(null);
      }
      releaseVideoAfterSwipe(stalePlayer);
      Log.i(TAG, "release " + key);
    }
  }

  private void releaseAllPlayers() {
    clearProgressDuration();
    cancelSelectedPlaybackRequest();
    cancelGalleryContinuation();
    failedVideoRetry = null;
    pauseFrameLoading();
    cancelStageGestures();
    cancelGalleryAutoAdvance();
    dismissPlaybackToolbar();
    stopProgressUpdates();
    for (PlayerView cachedView : playerViews.values()) cachedView.setPlayer(null);
    for (ExoPlayer cachedPlayer : playerCache.values()) playbackFallback.releasePlayerResources(cachedPlayer);
    stopGallerySegmentPlayback(null, true);
    releaseGallerySoundPlayer();
    playerCache.clear();
    playerViews.clear();
    failedPlayerIndexes.clear();
    activePlayer = null;
  }

  private final class StageGestureOwner {
    final int index, mediaIndex;
    final ShortVideoHolder holder;
    final ShortVideoItem item;
    final ExoPlayer player, sound;
    final Object binding;
    final MediaItem soundMedia;
    final GalleryMedia media;
    final long generation, audioGeneration;
    final boolean failed;
    StageGestureOwner(int index, ShortVideoHolder holder, ShortVideoItem item) {
      this.index = index; this.holder = holder; this.item = item;
      player = activePlayer;
      binding = player == null ? null : item.isGallery() ? player.getCurrentMediaItem() : playbackFallback.bindingOwner(player);
      mediaIndex = item.isGallery() ? holder.galleryIndex : -1;
      media = item.isGallery() ? galleryMediaAt(item, mediaIndex) : null;
      sound = item.isGallery() && gallerySoundFeedIndex == index ? gallerySoundPlayer : null;
      soundMedia = sound == null ? null : sound.getCurrentMediaItem();
      generation = stageGestureGeneration; audioGeneration = feedPlayback.audioInterruptionGeneration();
      failed = failedPlayerIndexes.contains(index);
    }
  }

  private boolean stageGestureVisible() {
    return activityResumed && !destroying && !isFinishing() && authorOverlay == null
      && !commentsOpen() && !feedSearchOpen() && playbackToolbarOverlay == null;
  }

  private StageGestureOwner captureStageGestureOwner(int index) {
    if (!stageGestureVisible() || index != currentIndex || index < 0 || index >= videos.size()) return null;
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder == null) return null;
    ShortVideoItem item = videos.get(index);
    if (!item.isGallery() && activePlayer != null && playerCache.get(index) != activePlayer) return null;
    return new StageGestureOwner(index, holder, item);
  }

  private boolean ownsStageGesture(StageGestureOwner owner) {
    if (owner == null || !stageGestureVisible() || owner.generation != stageGestureGeneration
      || owner.audioGeneration != feedPlayback.audioInterruptionGeneration() || owner.index != currentIndex
      || owner.index < 0 || owner.index >= videos.size() || videos.get(owner.index) != owner.item
      || attachedHolders.get(owner.index) != owner.holder || owner.player != activePlayer
      || owner.failed != failedPlayerIndexes.contains(owner.index)) return false;
    if (!owner.item.isGallery()) return owner.player == null
      || (playerCache.get(owner.index) == owner.player && playbackFallback.isBound(owner.player, owner.binding));
    if (owner.holder.galleryIndex != owner.mediaIndex || galleryMediaAt(owner.item, owner.mediaIndex) != owner.media) return false;
    if (owner.player != null && (owner.player != gallerySegmentPlayer || gallerySegmentFeedIndex != owner.index
      || gallerySegmentMediaIndex != owner.mediaIndex || owner.player.getCurrentMediaItem() != owner.binding)) return false;
    ExoPlayer sound = gallerySoundFeedIndex == owner.index ? gallerySoundPlayer : null;
    return sound == owner.sound && (sound == null || sound.getCurrentMediaItem() == owner.soundMedia);
  }

  private void cancelStageTouch(ShortVideoHolder holder, View view) {
    if (holder == null) return;
    cancelStageLongPress(holder);
    holder.touchActive = false; holder.horizontalGesture = false; holder.verticalGesture = false;
    holder.longPressTriggered = false; holder.galleryPanning = false; holder.galleryScaling = false;
    if (galleryScaleHolder == holder) galleryScaleHolder = null;
    cancelGalleryDrag(holder);
    setParentInterceptDisallowed(view, false);
    if (stageTouchHolder == holder) { stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null; }
    refreshScreenAwake();
  }

  private void cancelStageGestures() {
    stageGestureGeneration++;
    clearPendingStageTap();
    View origin = stageTouchView;
    ShortVideoHolder originHolder = stageTouchHolder;
    for (ShortVideoHolder holder : new ArrayList<>(attachedHolders.values())) cancelStageTouch(holder, holder == originHolder ? origin : null);
    stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null;
  }

  private void invalidateGalleryStageGesture(ShortVideoHolder holder, int mediaIndex) {
    if (holder.index == currentIndex && holder.galleryIndex != mediaIndex) cancelStageGestures();
  }

  private boolean rejectStageTouch(ShortVideoHolder holder, View view, MotionEvent event) {
    int action = event.getActionMasked();
    if (action == MotionEvent.ACTION_DOWN) {
      if (stageTouchHolder != null) cancelStageTouch(stageTouchHolder, stageTouchView);
      StageGestureOwner owner = captureStageGestureOwner(holder.index);
      if (owner == null || owner.holder != holder || event.getPointerCount() != 1) { cancelStageTouch(holder, view); return true; }
      stageTouchOwner = owner; stageTouchHolder = holder; stageTouchView = view;
      suppressPagerGestureCommit = false;
      return false;
    }
    if (stageTouchHolder != holder || !ownsStageGesture(stageTouchOwner)) { cancelStageTouch(holder, view); return true; }
    if (event.getPointerCount() > 1 || action == MotionEvent.ACTION_POINTER_DOWN || action == MotionEvent.ACTION_POINTER_UP) {
      clearPendingStageTap(); suppressPagerGestureCommit = true; cancelStageTouch(holder, view); return true;
    }
    return false;
  }

  private void handleStageTap(int index) {
    handleOwnedStageTap(captureStageGestureOwner(index));
  }

  private void handleOwnedStageTap(StageGestureOwner owner) {
    if (!ownsStageGesture(owner)) return;
    int index = owner.index;
    long now = SystemClock.uptimeMillis();
    ShortVideoHolder holder = owner.holder;
    long doubleTapWindow = holder != null && videos.get(index).isGallery() && holder.galleryZoomScale > 1.001f
      ? 420L
      : STAGE_DOUBLE_TAP_MS;
    if (pendingStageTapRunnable != null && ownsStageGesture(pendingStageTapOwner)
      && lastStageTapIndex == index && now - lastStageTapAt <= doubleTapWindow) {
      clearPendingStageTap();
      if (holder != null && videos.get(index).isGallery() && holder.galleryZoomScale > 1.001f) {
        animateGalleryZoomReset(holder, true);
        return;
      }
      float tapX = holder == null ? Float.NaN : holder.lastTapX;
      float tapY = holder == null ? Float.NaN : holder.lastTapY;
      activateLike(videos.get(index), true, tapX, tapY, false);
      return;
    }
    clearPendingStageTap();
    lastStageTapAt = now;
    lastStageTapIndex = index;
    pendingStageTapOwner = owner;
    boolean revealControls = controlsHidden;
    boolean play = activePlayer != null && (!activePlayer.getPlayWhenReady() || activePlayer.getPlaybackState() == Player.STATE_ENDED);
    pendingStageTapRunnable = new Runnable() {
      @Override public void run() {
        if (pendingStageTapRunnable != this) return;
        boolean current = ownsStageGesture(owner);
        clearPendingStageTap();
        if (!current) return;
        if (owner.failed) retryPlaybackAt(index);
        else if (retryGalleryImagePlayback()) return;
        else if (retryGallerySegmentPlayback()) return;
        else if (revealControls) setControlsHidden(false, true);
        else if (activePlayer != null) {
          if (play) {
            if (activePlayer.getPlaybackState() == Player.STATE_ENDED) activePlayer.seekTo(0);
            feedPlayback.requestExplicitPlayback();
            activePlayer.play(); startProgressUpdates();
          } else { activePlayer.pause(); updateActiveProgress(); }
          syncPlayIndicator(index, activePlayer);
        }
      }
    };
    mainHandler.postDelayed(pendingStageTapRunnable, STAGE_DOUBLE_TAP_MS);
  }

  private boolean handleStageTouch(ShortVideoHolder holder, View view, MotionEvent event) {
    if (holder == null || event == null) return false;
    int action = event.getActionMasked();
    if (rejectStageTouch(holder, view, event)) return true;
    if (action == MotionEvent.ACTION_DOWN) {
      holder.touchStartX = event.getX();
      holder.touchStartY = event.getY();
      holder.touchStartAtMs = SystemClock.uptimeMillis();
      holder.touchActive = true;
      refreshScreenAwake();
      holder.horizontalGesture = false;
      holder.longPressTriggered = false;
      scheduleStageLongPress(holder, view);
      return false;
    }
    if (!holder.touchActive) return false;
    if (action == MotionEvent.ACTION_MOVE) {
      float dx = event.getX() - holder.touchStartX;
      float dy = event.getY() - holder.touchStartY;
      if (Math.abs(dx) > dp(LONG_PRESS_CANCEL_DISTANCE_DP) || Math.abs(dy) > dp(LONG_PRESS_CANCEL_DISTANCE_DP)) {
        cancelStageLongPress(holder);
      }
      if (!holder.horizontalGesture && Math.abs(dx) > dp(22) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO) {
        holder.horizontalGesture = true;
        setParentInterceptDisallowed(view, true);
      }
      if (holder.horizontalGesture) updateGalleryDrag(holder, dx);
      return holder.horizontalGesture;
    }
    if (action == MotionEvent.ACTION_UP) {
      StageGestureOwner owner = stageTouchOwner;
      holder.lastTapX = event.getRawX();
      holder.lastTapY = event.getRawY();
      float dx = event.getX() - holder.touchStartX;
      float dy = event.getY() - holder.touchStartY;
      boolean horizontal = holder.horizontalGesture || (Math.abs(dx) > dp(72) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO);
      holder.touchActive = false;
      holder.horizontalGesture = false;
      refreshScreenAwake();
      boolean consumedLongPress = holder.longPressTriggered;
      holder.longPressTriggered = false;
      cancelStageLongPress(holder);
      setParentInterceptDisallowed(view, false);
      if (stageTouchHolder == holder) { stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null; }
      if (view != null) view.setPressed(false);
      if (consumedLongPress) return true;
      if (!horizontal) {
        if (Math.abs(dx) <= dp(18) && Math.abs(dy) <= dp(18)) handleOwnedStageTap(owner);
        return true;
      }
      if (finishGalleryDrag(holder, dx, galleryDragVelocity(holder, dx))) return true;
      handleHorizontalSwipe(holder.index, dx);
      return true;
    }
    if (action == MotionEvent.ACTION_CANCEL) {
      clearPendingStageTap();
      cancelStageTouch(holder, view);
    }
    return false;
  }

  private boolean handleGestureLayerTouch(ShortVideoHolder holder, View view, MotionEvent event) {
    if (holder == null || event == null) return true;
    if (handleGalleryScaleAndPanTouch(holder, view, event)) return true;
    int action = event.getActionMasked();
    if (rejectStageTouch(holder, view, event)) return true;
    if (action == MotionEvent.ACTION_DOWN) {
      holder.touchStartX = event.getRawX();
      holder.touchStartY = event.getRawY();
      holder.touchStartAtMs = SystemClock.uptimeMillis();
      holder.touchActive = true;
      refreshScreenAwake();
      holder.horizontalGesture = false;
      holder.verticalGesture = false;
      holder.longPressTriggered = false;
      holder.lastTapX = Float.NaN;
      holder.lastTapY = Float.NaN;
      setParentInterceptDisallowed(view, false);
      scheduleStageLongPress(holder, view);
      return true;
    }
    if (!holder.touchActive) return true;
    if (action == MotionEvent.ACTION_MOVE) {
      float dx = event.getRawX() - holder.touchStartX;
      float dy = event.getRawY() - holder.touchStartY;
      if (Math.abs(dx) > dp(LONG_PRESS_CANCEL_DISTANCE_DP) || Math.abs(dy) > dp(LONG_PRESS_CANCEL_DISTANCE_DP)) {
        cancelStageLongPress(holder);
      }
      if (!holder.horizontalGesture && !holder.verticalGesture && Math.abs(dx) > dp(18) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO) {
        holder.horizontalGesture = true;
        setParentInterceptDisallowed(view, true);
      } else if (!holder.horizontalGesture && !holder.verticalGesture && Math.abs(dy) > dp(14) && Math.abs(dy) > Math.abs(dx) * 1.05f) {
        holder.verticalGesture = true;
        setParentInterceptDisallowed(view, false);
      }
      if (holder.horizontalGesture) updateGalleryDrag(holder, dx);
      return true;
    }
    if (action == MotionEvent.ACTION_UP) {
      StageGestureOwner owner = stageTouchOwner;
      holder.lastTapX = event.getRawX();
      holder.lastTapY = event.getRawY();
      float dx = event.getRawX() - holder.touchStartX;
      float dy = event.getRawY() - holder.touchStartY;
      boolean consumedLongPress = holder.longPressTriggered;
      boolean horizontal = holder.horizontalGesture || (Math.abs(dx) > dp(72) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO);
      boolean vertical = holder.verticalGesture || (Math.abs(dy) > dp(32) && Math.abs(dy) > Math.abs(dx) * 1.05f);
      holder.touchActive = false;
      holder.horizontalGesture = false;
      holder.verticalGesture = false;
      holder.longPressTriggered = false;
      refreshScreenAwake();
      cancelStageLongPress(holder);
      setParentInterceptDisallowed(view, false);
      if (stageTouchHolder == holder) { stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null; }
      if (consumedLongPress) return true;
      if (horizontal) {
        if (!finishGalleryDrag(holder, dx, galleryDragVelocity(holder, dx))) handleHorizontalSwipe(holder.index, dx);
      } else if (!vertical) {
        handleOwnedStageTap(owner);
      }
      return true;
    }
    if (action == MotionEvent.ACTION_CANCEL) {
      clearPendingStageTap();
      cancelStageTouch(holder, view);
    }
    return true;
  }

  private void scheduleStageLongPress(ShortVideoHolder holder, View view) {
    cancelStageLongPress(holder);
    StageGestureOwner owner = stageTouchHolder == holder ? stageTouchOwner : null;
    if (!ownsStageGesture(owner)) return;
    holder.longPressRunnable = new Runnable() {
      @Override public void run() {
        if (holder.longPressRunnable != this) return;
        holder.longPressRunnable = null;
        if (!ownsStageGesture(owner) || (!holder.touchActive && !holder.galleryPanning)
          || holder.horizontalGesture || holder.verticalGesture) return;
        holder.longPressTriggered = true;
        clearPendingStageTap();
        if (view != null) view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS);
        showPlaybackToolbar(owner.item);
      }
    };
    mainHandler.postDelayed(holder.longPressRunnable, 560);
  }

  private void cancelStageLongPress(ShortVideoHolder holder) {
    if (holder != null && holder.longPressRunnable != null) {
      mainHandler.removeCallbacks(holder.longPressRunnable);
      holder.longPressRunnable = null;
    }
  }

  private boolean handleGalleryScaleAndPanTouch(ShortVideoHolder holder, View view, MotionEvent event) {
    if (holder.index < 0 || holder.index >= videos.size() || !videos.get(holder.index).isGallery()) return false;
    GalleryMedia activeMedia = galleryMediaAt(videos.get(holder.index), holder.galleryIndex);
    if (activeMedia != null && activeMedia.isVideo()) return false;
    galleryScaleHolder = holder;
    if (galleryScaleDetector != null) galleryScaleDetector.onTouchEvent(event);
    int action = event.getActionMasked();
    boolean multiTouch = event.getPointerCount() > 1 || (galleryScaleDetector != null && galleryScaleDetector.isInProgress()) || holder.galleryScaling;
    if (multiTouch) {
      suppressPagerGestureCommit = true;
      clearPendingStageTap();
      cancelStageLongPress(holder);
      holder.touchActive = false;
      if (stageTouchHolder == holder) { stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null; }
      holder.horizontalGesture = false;
      holder.verticalGesture = false;
      holder.galleryPanning = false;
      setParentInterceptDisallowed(view, true);
      int remainingIndex = 0;
      if (action == MotionEvent.ACTION_POINTER_UP && event.getPointerCount() > 1 && event.getActionIndex() == 0) remainingIndex = 1;
      if (remainingIndex < event.getPointerCount()) {
        holder.galleryZoomLastX = event.getX(remainingIndex);
        holder.galleryZoomLastY = event.getY(remainingIndex);
      }
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
        holder.galleryScaling = false;
        setParentInterceptDisallowed(view, false);
        galleryScaleHolder = null;
      }
      return true;
    }
    if (holder.galleryZoomScale <= 1.001f) {
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) galleryScaleHolder = null;
      return false;
    }
    if (rejectStageTouch(holder, view, event)) return true;
    suppressPagerGestureCommit = true;
    setParentInterceptDisallowed(view, true);
    if (action == MotionEvent.ACTION_DOWN) {
      holder.galleryPanning = true;
      holder.galleryPanMoved = false;
      holder.longPressTriggered = false;
      holder.galleryZoomLastX = event.getX();
      holder.galleryZoomLastY = event.getY();
      scheduleStageLongPress(holder, view);
      return true;
    }
    if (action == MotionEvent.ACTION_MOVE) {
      float deltaX = event.getX() - holder.galleryZoomLastX;
      float deltaY = event.getY() - holder.galleryZoomLastY;
      holder.galleryZoomLastX = event.getX();
      holder.galleryZoomLastY = event.getY();
      if (Math.abs(deltaX) > dp(1) || Math.abs(deltaY) > dp(1)) {
        holder.galleryPanMoved = true;
        clearPendingStageTap();
        cancelStageLongPress(holder);
      }
      applyGalleryPan(holder, holder.cover.getTranslationX() + deltaX, holder.cover.getTranslationY() + deltaY);
      return true;
    }
    if (action == MotionEvent.ACTION_UP) {
      StageGestureOwner owner = stageTouchOwner;
      holder.lastTapX = event.getRawX();
      holder.lastTapY = event.getRawY();
      boolean consumedLongPress = holder.longPressTriggered;
      boolean tap = !holder.galleryPanMoved && !consumedLongPress;
      holder.galleryPanning = false;
      holder.galleryPanMoved = false;
      holder.longPressTriggered = false;
      cancelStageLongPress(holder);
      setParentInterceptDisallowed(view, false);
      galleryScaleHolder = null;
      if (stageTouchHolder == holder) { stageTouchOwner = null; stageTouchHolder = null; stageTouchView = null; }
      if (tap) handleOwnedStageTap(owner);
      return true;
    }
    if (action == MotionEvent.ACTION_CANCEL) {
      holder.galleryPanning = false;
      holder.galleryPanMoved = false;
      holder.longPressTriggered = false;
      cancelStageLongPress(holder);
      clampGalleryPan(holder);
      setParentInterceptDisallowed(view, false);
      galleryScaleHolder = null;
      return true;
    }
    return true;
  }

  private final class GalleryScaleListener extends ScaleGestureDetector.SimpleOnScaleGestureListener {
    @Override
    public boolean onScaleBegin(ScaleGestureDetector detector) {
      ShortVideoHolder holder = galleryScaleHolder;
      if (holder == null || holder.index < 0 || holder.index >= videos.size() || !videos.get(holder.index).isGallery()) return false;
      if (holder.galleryDragSettling) return false;
      if (holder.galleryDragActive) resetGalleryDrag(holder, true);
      suppressPagerGestureCommit = true;
      holder.galleryScaling = true;
      holder.galleryPanning = false;
      clearPendingStageTap();
      cancelStageLongPress(holder);
      Log.i(TAG, "gallery zoom begin " + holder.index);
      return true;
    }

    @Override
    public boolean onScale(ScaleGestureDetector detector) {
      ShortVideoHolder holder = galleryScaleHolder;
      if (holder == null || !holder.galleryScaling) return false;
      float targetScale = Math.max(1f, Math.min(4f, holder.galleryZoomScale * detector.getScaleFactor()));
      applyGalleryZoom(holder, targetScale, detector.getFocusX(), detector.getFocusY());
      return true;
    }

    @Override
    public void onScaleEnd(ScaleGestureDetector detector) {
      ShortVideoHolder holder = galleryScaleHolder;
      if (holder == null) return;
      holder.galleryScaling = false;
      if (holder.galleryZoomScale < 1.04f) animateGalleryZoomReset(holder, false);
      else clampGalleryPan(holder);
      Log.i(TAG, "gallery zoom end " + holder.index + " scale=" + String.format(Locale.ROOT, "%.2f", holder.galleryZoomScale));
    }
  }

  private void applyGalleryZoom(ShortVideoHolder holder, float targetScale, float focusX, float focusY) {
    float oldScale = Math.max(1f, holder.galleryZoomScale);
    float nextScale = Math.max(1f, Math.min(4f, targetScale));
    float ratio = nextScale / oldScale;
    float centerX = holder.cover.getWidth() / 2f;
    float centerY = holder.cover.getHeight() / 2f;
    float translatedX = holder.cover.getTranslationX() * ratio + (focusX - centerX) * (1f - ratio);
    float translatedY = holder.cover.getTranslationY() * ratio + (focusY - centerY) * (1f - ratio);
    holder.galleryZoomScale = nextScale;
    refreshScreenAwake();
    holder.cover.setPivotX(centerX);
    holder.cover.setPivotY(centerY);
    holder.cover.setScaleX(nextScale);
    holder.cover.setScaleY(nextScale);
    applyGalleryPan(holder, translatedX, translatedY);
    syncGalleryZoomCounter(holder);
  }

  private void applyGalleryPan(ShortVideoHolder holder, float requestedX, float requestedY) {
    float[] bounds = galleryPanBounds(holder);
    holder.cover.setTranslationX(Math.max(-bounds[0], Math.min(bounds[0], requestedX)));
    holder.cover.setTranslationY(Math.max(-bounds[1], Math.min(bounds[1], requestedY)));
  }

  private void clampGalleryPan(ShortVideoHolder holder) {
    applyGalleryPan(holder, holder.cover.getTranslationX(), holder.cover.getTranslationY());
  }

  private float[] galleryPanBounds(ShortVideoHolder holder) {
    float viewWidth = Math.max(1f, holder.cover.getWidth());
    float viewHeight = Math.max(1f, holder.cover.getHeight());
    float contentWidth = viewWidth;
    float contentHeight = viewHeight;
    if (holder.cover.getDrawable() != null
      && holder.cover.getDrawable().getIntrinsicWidth() > 0
      && holder.cover.getDrawable().getIntrinsicHeight() > 0) {
      float drawableWidth = holder.cover.getDrawable().getIntrinsicWidth();
      float drawableHeight = holder.cover.getDrawable().getIntrinsicHeight();
      float fitScale = Math.min(viewWidth / drawableWidth, viewHeight / drawableHeight);
      contentWidth = drawableWidth * fitScale;
      contentHeight = drawableHeight * fitScale;
    }
    return new float[] {
      Math.max(0f, (contentWidth * holder.galleryZoomScale - viewWidth) / 2f),
      Math.max(0f, (contentHeight * holder.galleryZoomScale - viewHeight) / 2f)
    };
  }

  private void animateGalleryZoomReset(ShortVideoHolder holder, boolean announce) {
    if (holder == null) return;
    holder.cover.animate().cancel();
    holder.galleryZoomScale = 1f;
    holder.cover.animate()
      .scaleX(1f)
      .scaleY(1f)
      .translationX(0f)
      .translationY(0f)
      .setDuration(220)
      .setInterpolator(GALLERY_SETTLE_INTERPOLATOR)
      .withEndAction(() -> {
        resetGalleryZoom(holder, false);
        if (announce) showTransientStatus("已恢复原图大小");
        Log.i(TAG, "gallery zoom reset " + holder.index);
      })
      .start();
    syncGalleryZoomCounter(holder);
  }

  private void resetGalleryZoom(ShortVideoHolder holder, boolean clearHolder) {
    if (holder == null) return;
    holder.cover.animate().cancel();
    holder.galleryZoomScale = 1f;
    holder.galleryScaling = false;
    holder.galleryPanning = false;
    holder.galleryPanMoved = false;
    holder.cover.setPivotX(holder.cover.getWidth() / 2f);
    holder.cover.setPivotY(holder.cover.getHeight() / 2f);
    holder.cover.setScaleX(1f);
    holder.cover.setScaleY(1f);
    holder.cover.setTranslationX(0f);
    holder.cover.setTranslationY(0f);
    if (!clearHolder) syncGalleryZoomCounter(holder);
  }

  private void syncGalleryZoomCounter(ShortVideoHolder holder) {
    if (holder == null || holder.index < 0 || holder.index >= videos.size()) return;
    ShortVideoItem item = videos.get(holder.index);
    if (!item.isGallery()) return;
    String scale = holder.galleryZoomScale > 1.01f
      ? " · " + String.format(Locale.ROOT, "%.1f×", holder.galleryZoomScale)
      : "";
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    String kind = media != null && media.isVideo()
      ? " · 视频播放中"
      : (item.galleryItems.size() > 1 ? " · 4秒自动播放" : "");
    if (item.sound.isPlayable()) kind += " · 配乐";
    holder.galleryCounter.setText("图文 · " + (holder.galleryIndex + 1) + " / " + item.galleryItems.size() + kind + scale);
    holder.galleryCounter.setContentDescription("图文第 " + (holder.galleryIndex + 1) + " 项，共 " + item.galleryItems.size()
      + " 项" + (media != null && media.isVideo() ? "，当前为视频" : "")
      + (item.sound.isPlayable() ? "，包含配乐 " + item.sound.title : "")
      + (holder.galleryZoomScale > 1.01f ? "，当前放大 " + String.format(Locale.ROOT, "%.1f 倍", holder.galleryZoomScale) : ""));
  }

  private boolean updateGalleryDrag(ShortVideoHolder holder, float deltaX) {
    if (!isMultiImageGallery(holder) || holder.galleryDragSettling) return false;
    if (holder.galleryZoomScale > 1.001f) return true;
    ShortVideoItem item = videos.get(holder.index);
    int direction = deltaX < 0 ? 1 : (deltaX > 0 ? -1 : 0);
    if (direction == 0) return true;
    if (!holder.galleryDragActive) {
      clearPendingStageTap();
      holder.galleryCurrentLayer.animate().cancel();
      holder.galleryPreviewLayer.animate().cancel();
      holder.galleryDragActive = true;
      holder.galleryDragVisualX = 0f;
    }
    if (direction != holder.galleryDragDirection) prepareGalleryDragPreview(holder, item, direction);
    int targetIndex = holder.galleryIndex + direction;
    boolean canMove = targetIndex >= 0 && targetIndex < item.galleryItems.size();
    float width = Math.max(1f, holder.stage.getWidth());
    float bounded = Math.signum(deltaX) * Math.min(Math.abs(deltaX), width * 1.06f);
    float visualX = canMove ? bounded : deltaX * 0.22f;
    holder.galleryDragVisualX = visualX;
    holder.galleryCurrentLayer.setTranslationX(visualX);
    if (holder.galleryPreviewLayer.getVisibility() == View.VISIBLE && holder.galleryDragTargetIndex == targetIndex) {
      holder.galleryPreviewLayer.setTranslationX(visualX + (direction > 0 ? width : -width));
    }
    return true;
  }

  private void prepareGalleryDragPreview(ShortVideoHolder holder, ShortVideoItem item, int direction) {
    holder.galleryPreviewLayer.animate().cancel();
    holder.galleryPreviewLayer.setVisibility(View.GONE);
    holder.galleryPreview.setImageDrawable(null);
    holder.galleryPreview.setTag(null);
    holder.galleryDragDirection = direction;
    int targetIndex = holder.galleryIndex + direction;
    holder.galleryDragTargetIndex = targetIndex;
    if (targetIndex < 0 || targetIndex >= item.galleryItems.size()) return;
    String key = galleryCacheKey(item, targetIndex);
    Bitmap cached = frameCache.get(key);
    if (cached == null && targetIndex == 0) cached = frameCache.get(item.id);
    if (cached != null) {
      showGalleryDragPreview(holder, item, targetIndex, direction, key, cached);
      return;
    }
    GalleryMedia media = item.galleryItems.get(targetIndex);
    requestFrame(key, () -> loadGalleryMediaFrame(media),
      bitmap -> showGalleryDragPreview(holder, item, targetIndex, direction, key, bitmap));
  }

  private void showGalleryDragPreview(ShortVideoHolder holder, ShortVideoItem item, int targetIndex, int direction, String key, Bitmap bitmap) {
    if (!holder.galleryDragActive || holder.galleryDragSettling) return;
    if (holder.index < 0 || holder.index >= videos.size() || videos.get(holder.index) != item) return;
    if (holder.galleryDragTargetIndex != targetIndex || holder.galleryDragDirection != direction) return;
    float width = Math.max(1f, holder.stage.getWidth());
    holder.galleryPreview.setTag(key);
    holder.galleryPreview.setImageBitmap(bitmap);
    holder.galleryPreview.setScaleType(ImageView.ScaleType.FIT_CENTER);
    holder.galleryPreviewLayer.setTranslationX(holder.galleryDragVisualX + (direction > 0 ? width : -width));
    holder.galleryPreviewLayer.setVisibility(View.VISIBLE);
  }

  private boolean finishGalleryDrag(ShortVideoHolder holder, float deltaX, float velocityX) {
    if (!isMultiImageGallery(holder)) return false;
    if (!holder.galleryDragActive) return stepGallery(holder.index, deltaX);
    ShortVideoItem item = videos.get(holder.index);
    float rawDelta = deltaX != 0f ? deltaX : holder.galleryDragVisualX;
    int direction = rawDelta < 0 ? 1 : (rawDelta > 0 ? -1 : holder.galleryDragDirection);
    int targetIndex = holder.galleryIndex + direction;
    boolean canMove = direction != 0 && targetIndex >= 0 && targetIndex < item.galleryItems.size();
    float width = Math.max(1f, holder.stage.getWidth());
    boolean distanceReady = Math.abs(rawDelta) >= Math.min(dp(116), width * 0.24f);
    float density = getResources().getDisplayMetrics().density;
    boolean velocityReady = Math.abs(velocityX) >= density * 0.5f
      && Math.signum(velocityX) == Math.signum(rawDelta)
      && Math.abs(rawDelta) >= dp(24);
    if (!canMove && direction != 0 && (distanceReady || velocityReady)) {
      commitGalleryBoundary(holder, item, direction, rawDelta, velocityX);
      return true;
    }
    boolean shouldCommit = canMove && (distanceReady || velocityReady);
    String targetKey = canMove ? galleryCacheKey(item, targetIndex) : "";
    boolean previewReady = shouldCommit
      && holder.galleryPreviewLayer.getVisibility() == View.VISIBLE
      && holder.galleryPreview.getDrawable() != null
      && targetKey.equals(holder.galleryPreview.getTag());
    settleGalleryDrag(holder, item, targetIndex, direction, shouldCommit, previewReady, rawDelta, velocityX);
    return true;
  }

  private void commitGalleryBoundary(ShortVideoHolder holder, ShortVideoItem item, int direction, float deltaX, float velocityX) {
    holder.galleryDragActive = false;
    holder.galleryDragSettling = true;
    holder.galleryPreviewLayer.animate().cancel();
    holder.galleryPreviewLayer.setVisibility(View.GONE);
    float target = direction < 0 ? dp(72) : -dp(72);
    holder.galleryCurrentLayer.animate().cancel();
    holder.galleryCurrentLayer.animate()
      .translationX(target)
      .alpha(0.88f)
      .setDuration(140)
      .setInterpolator(GALLERY_SETTLE_INTERPOLATOR)
      .withEndAction(() -> {
        if (attachedHolders.get(holder.index) != holder || holder.index < 0 || holder.index >= videos.size() || videos.get(holder.index) != item) {
          resetGalleryDrag(holder, true);
          return;
        }
        resetGalleryDrag(holder, true);
        holder.itemView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
        if (direction < 0) {
          Log.i(TAG, "gallery boundary back " + holder.index + " distance=" + Math.round(Math.abs(deltaX))
            + " velocity=" + String.format(Locale.ROOT, "%.2f", Math.abs(velocityX)));
          navigateBack();
        } else if (isViewingAuthorFeed()) {
          Log.i(TAG, "gallery boundary author blocked " + holder.index);
          showTransientStatus("已在作者页，返回可回到上一层");
        } else {
          Log.i(TAG, "gallery boundary author " + holder.index + " distance=" + Math.round(Math.abs(deltaX))
            + " velocity=" + String.format(Locale.ROOT, "%.2f", Math.abs(velocityX)));
          showAuthorPanel(item);
        }
      })
      .start();
  }

  private float galleryDragVelocity(ShortVideoHolder holder, float deltaX) {
    long elapsedMs = Math.max(1L, SystemClock.uptimeMillis() - holder.touchStartAtMs);
    return deltaX / elapsedMs;
  }

  private void settleGalleryDrag(ShortVideoHolder holder, ShortVideoItem item, int targetIndex, int direction, boolean commit, boolean previewReady, float deltaX, float velocityX) {
    holder.galleryDragActive = false;
    holder.galleryDragSettling = true;
    float width = Math.max(1f, holder.stage.getWidth());
    float coverTarget = commit && previewReady ? (direction > 0 ? -width : width) : 0f;
    float previewTarget = commit && previewReady ? 0f : (direction > 0 ? width : -width);
    if (holder.galleryPreviewLayer.getVisibility() == View.VISIBLE) {
      holder.galleryPreviewLayer.animate()
        .translationX(previewTarget)
        .setDuration(220)
        .setInterpolator(GALLERY_SETTLE_INTERPOLATOR)
        .start();
    }
    holder.galleryCurrentLayer.animate()
      .translationX(coverTarget)
      .setDuration(220)
      .setInterpolator(GALLERY_SETTLE_INTERPOLATOR)
      .withEndAction(() -> {
        if (attachedHolders.get(holder.index) != holder || holder.index < 0 || holder.index >= videos.size() || videos.get(holder.index) != item) {
          resetGalleryDrag(holder, true);
          return;
        }
        if (commit && previewReady && holder.galleryPreview.getDrawable() != null) {
          holder.cover.setImageDrawable(holder.galleryPreview.getDrawable());
          holder.cover.setTag(holder.galleryPreview.getTag());
          holder.galleryIndex = targetIndex;
          galleryPositions.put(item.id, targetIndex);
          resetGalleryZoom(holder, true);
          resetGalleryDrag(holder, true);
          bindGallery(holder, item, targetIndex, 0);
          holder.itemView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
          Log.i(TAG, "gallery drag commit " + holder.index + " " + (targetIndex + 1) + "/" + item.galleryItems.size()
            + " distance=" + Math.round(Math.abs(deltaX)) + " velocity=" + String.format(Locale.ROOT, "%.2f", Math.abs(velocityX)));
          return;
        }
        resetGalleryDrag(holder, true);
        if (commit) {
          bindGallery(holder, item, targetIndex, direction);
          holder.itemView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
          Log.i(TAG, "gallery drag commit delayed " + holder.index + " " + (targetIndex + 1) + "/" + item.galleryItems.size());
        } else {
          Log.i(TAG, "gallery drag rebound " + holder.index + " distance=" + Math.round(Math.abs(deltaX)));
        }
      })
      .start();
  }

  private boolean cancelGalleryDrag(ShortVideoHolder holder) {
    if (holder == null || !holder.galleryDragActive || holder.index < 0 || holder.index >= videos.size()) return false;
    ShortVideoItem item = videos.get(holder.index);
    settleGalleryDrag(holder, item, holder.galleryIndex, holder.galleryDragDirection, false, false, holder.galleryDragVisualX, 0f);
    return true;
  }

  private boolean isMultiImageGallery(ShortVideoHolder holder) {
    if (holder == null || holder.index < 0 || holder.index >= videos.size()) return false;
    ShortVideoItem item = videos.get(holder.index);
    return item.isGallery() && item.galleryItems.size() > 1;
  }

  private void resetGalleryDrag(ShortVideoHolder holder, boolean clearPreview) {
    if (holder == null) return;
    holder.galleryCurrentLayer.animate().cancel();
    holder.galleryCurrentLayer.setTranslationX(0f);
    holder.galleryCurrentLayer.setAlpha(1f);
    holder.galleryPreviewLayer.animate().cancel();
    holder.galleryPreviewLayer.setTranslationX(0f);
    holder.galleryPreviewLayer.setAlpha(1f);
    if (clearPreview) {
      holder.galleryPreviewLayer.setVisibility(View.GONE);
      holder.galleryPreview.setImageDrawable(null);
      holder.galleryPreview.setTag(null);
    }
    holder.galleryDragActive = false;
    holder.galleryDragSettling = false;
    holder.galleryDragDirection = 0;
    holder.galleryDragTargetIndex = -1;
    holder.galleryDragVisualX = 0f;
  }

  private void handleHorizontalSwipe(int index, float deltaX) {
    if (index < 0 || index >= videos.size()) return;
    clearPendingStageTap();
    if (stepGallery(index, deltaX)) return;
    if (deltaX > 0) {
      boolean authorFeed = isViewingAuthorFeed();
      Log.i(TAG, "horizontal swipe right index=" + index + " authorFeed=" + authorFeed);
      if (authorFeed && navigationStack.isEmpty()) {
        showAuthorPanel(videos.get(index));
        return;
      }
      navigateBack();
      return;
    }
    if (isViewingAuthorFeed()) {
      Log.i(TAG, "horizontal swipe left blocked in author feed index=" + index);
      showTransientStatus("已在作者页，右滑返回");
      return;
    }
    Log.i(TAG, "horizontal swipe left open author index=" + index);
    showAuthorPanel(videos.get(index));
  }

  private boolean stepGallery(int index, float deltaX) {
    if (index < 0 || index >= videos.size()) return false;
    ShortVideoItem item = videos.get(index);
    if (!item.isGallery() || item.galleryItems.size() <= 1) return false;
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder == null) return true;
    if (holder.galleryZoomScale > 1.001f) {
      animateGalleryZoomReset(holder, true);
      return true;
    }
    int direction = deltaX < 0 ? 1 : -1;
    int target = holder.galleryIndex + direction;
    if (target < 0 || target >= item.galleryItems.size()) {
      commitGalleryBoundary(holder, item, direction, deltaX, galleryDragVelocity(holder, deltaX));
      return true;
    }
    bindGallery(holder, item, target, direction);
    holder.itemView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);
    Log.i(TAG, "gallery media " + index + " " + (target + 1) + "/" + item.galleryItems.size());
    return true;
  }

  private boolean isBoundGallery(ShortVideoHolder holder, ShortVideoItem item) {
    return holder != null && item != null && item.isGallery() && holder.index >= 0 && holder.index < videos.size()
      && attachedHolders.get(holder.index) == holder && videos.get(holder.index) == item;
  }
  private void bindGallery(ShortVideoHolder holder, ShortVideoItem item, int requestedIndex, int direction) {
    if (!isBoundGallery(holder, item)) return;
    boolean currentGallery = holder.index == currentIndex;
    int galleryIndex = Math.max(0, Math.min(requestedIndex, item.galleryItems.size() - 1));
    GalleryMedia targetMedia = galleryMediaAt(item, galleryIndex);
    String imageKey = targetMedia != null && !targetMedia.isVideo() ? galleryCacheKey(item, galleryIndex) : "";
    boolean sameImage = direction == 0 && holder.galleryImageReadiness != null && holder.galleryImageReadiness.key.equals(imageKey);
    if (currentGallery && !sameImage) cancelGalleryAutoAdvance();
    if (!sameImage) {
      holder.galleryImageReadiness = imageKey.length() == 0 ? null : new NativeShortVideoGalleryImageReadiness(imageKey, GALLERY_IMAGE_AUTO_ADVANCE_MS);
      resetGalleryZoom(holder, true);
    }
    if (currentGallery) invalidateGalleryStageGesture(holder, galleryIndex);
    if (currentGallery) feedPlayback.selectGalleryMedia(item.id, galleryIndex,
      targetMedia == null ? null : (targetMedia.isVideo() ? "video:" : "image:") + targetMedia.url);
    holder.galleryIndex = galleryIndex;
    galleryPositions.put(item.id, galleryIndex);
    invalidateGalleryContinuation();
    refreshFrameLoadingWindow();
    holder.cover.setScaleType(ImageView.ScaleType.FIT_CENTER);
    holder.cover.setVisibility(View.VISIBLE);
    holder.playIndicator.setVisibility(View.GONE);
    syncGalleryZoomCounter(holder);
    rebuildGalleryProgress(holder, item.galleryItems.size(), galleryIndex);
    holder.galleryCounter.setVisibility(!controlsHidden && !item.isSingleLivePhoto() ? View.VISIBLE : View.GONE);
    holder.galleryProgress.setVisibility(!controlsHidden && !item.isSingleLivePhoto()
      && item.galleryItems.size() > 1 && item.galleryItems.size() <= 12
      ? View.VISIBLE
      : View.GONE);
    holder.progressTouch.setVisibility(View.GONE);
    GalleryMedia media = galleryMediaAt(item, galleryIndex);
    if (media != null && media.isVideo()) {
      holder.cover.setScaleType(videoFitMode ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
      holder.galleryVideo.setResizeMode(activeVideoResizeMode());
      holder.cover.setImageDrawable(null);
      holder.cover.setBackgroundColor(Color.BLACK);
      loadGalleryFrame(holder, item, galleryIndex, direction);
      if (currentGallery) playGallerySegment(holder, item, galleryIndex);
    } else {
      if (currentGallery && (gallerySegmentFeedIndex == holder.index || gallerySegmentView == holder.galleryVideo)) {
        stopGallerySegmentPlayback(holder, false);
      }
      holder.galleryVideo.setVisibility(View.GONE);
      loadGalleryImage(holder, item, galleryIndex, direction);
    }
    prefetchGalleryMedia(item, galleryIndex - 1);
    prefetchGalleryMedia(item, galleryIndex + 1);
  }
  private void rebuildGalleryProgress(ShortVideoHolder holder, int count, int activeIndex) {
    holder.galleryProgress.removeAllViews();
    if (count <= 1 || count > 12) return;
    for (int index = 0; index < count; index++) {
      View segment = new View(this);
      int color = index == activeIndex ? Color.WHITE : (index < activeIndex ? 0xA3FFFFFF : 0x52FFFFFF);
      segment.setBackground(roundedDrawable(color, dp(2)));
      LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, index == activeIndex ? dp(5) : dp(3), 1f);
      params.leftMargin = index == 0 ? 0 : dp(2);
      params.rightMargin = index == count - 1 ? 0 : dp(2);
      params.gravity = Gravity.CENTER_VERTICAL;
      holder.galleryProgress.addView(segment, params);
    }
  }

  private void loadGalleryImage(ShortVideoHolder holder, ShortVideoItem item, int galleryIndex, int direction) {
    if (galleryIndex < 0 || galleryIndex >= item.galleryItems.size()) return;
    String key = galleryCacheKey(item, galleryIndex);
    NativeShortVideoGalleryImageReadiness readiness = holder.galleryImageReadiness;
    if (readiness == null || !readiness.key.equals(key)) return;
    if (isGalleryImageReady(holder, item, galleryIndex)) return;
    if (readiness.failed) { restoreGalleryImageFailureStatus(); return; }
    readiness.ready = false;
    readiness.loading = true;
    long attempt = ++readiness.attempt;
    String url = item.galleryItems.get(galleryIndex).url;
    boolean changed = !key.equals(holder.cover.getTag());
    holder.cover.setTag(key);
    Bitmap cached = frameCache.get(key);
    if (cached != null) {
      showGalleryBitmap(holder, item, galleryIndex, cached, direction);
      return;
    }
    if (changed) holder.cover.setImageDrawable(null);
    Bitmap thumbnail = galleryIndex == 0 ? frameCache.get(item.id) : null;
    if (thumbnail != null) holder.cover.setImageBitmap(thumbnail);
    requestFrame(key, () -> loadBitmap(url, PLAYER_COVER_MAX_WIDTH, PLAYER_COVER_MAX_HEIGHT),
      bitmap -> {
        if (ownsGalleryImageRead(holder, item, galleryIndex, readiness, attempt)) showGalleryBitmap(holder, item, galleryIndex, bitmap, direction);
      }, () -> {
        if (!ownsGalleryImageRead(holder, item, galleryIndex, readiness, attempt)) return;
        readiness.loading = false;
        readiness.retrying = false;
        readiness.failed = true;
        restoreGalleryImageFailureStatus();
      });
  }

  private void loadGalleryFrame(ShortVideoHolder holder, ShortVideoItem item, int galleryIndex, int direction) {
    if (galleryIndex < 0 || galleryIndex >= item.galleryItems.size()) return;
    String key = galleryCacheKey(item, galleryIndex);
    GalleryMedia media = item.galleryItems.get(galleryIndex);
    holder.cover.setTag(key);
    Bitmap cached = frameCache.get(key);
    if (cached != null) {
      showGalleryBitmap(holder, item, galleryIndex, cached, direction);
      return;
    }
    requestFrame(key, () -> loadGalleryMediaFrame(media),
      bitmap -> {
        if (key.equals(galleryCacheKey(item, galleryIndex))) showGalleryBitmap(holder, item, galleryIndex, bitmap, direction);
      });
  }

  private void showGalleryBitmap(ShortVideoHolder holder, ShortVideoItem item, int galleryIndex, Bitmap bitmap, int direction) {
    if (bitmap == null || !isBoundGallery(holder, item) || holder.galleryIndex != galleryIndex) return;
    Object liveTag = holder.cover.getTag();
    if (!galleryCacheKey(item, galleryIndex).equals(liveTag)) return;
    holder.galleryCurrentLayer.animate().cancel();
    holder.cover.setImageBitmap(bitmap);
    holder.galleryCurrentLayer.setAlpha(direction == 0 ? 1f : 0.72f);
    holder.galleryCurrentLayer.setTranslationX(direction == 0 ? 0f : (direction > 0 ? dp(72) : -dp(72)));
    holder.galleryCurrentLayer.animate().alpha(1f).translationX(0f).setDuration(direction == 0 ? 0 : 220).start();
    GalleryMedia media = galleryMediaAt(item, galleryIndex);
    if (media != null && !media.isVideo() && holder.galleryImageReadiness != null
      && holder.galleryImageReadiness.key.equals(galleryCacheKey(item, galleryIndex))) {
      boolean ownedRetryStatus = holder.galleryImageReadiness.retrying && statusGeneration == holder.galleryImageReadiness.retryStatusGeneration
        && holder.index == currentIndex && pager.getCurrentItem() == currentIndex;
      holder.galleryImageReadiness.ready = true;
      holder.galleryImageReadiness.loading = false;
      holder.galleryImageReadiness.failed = false;
      holder.galleryImageReadiness.retrying = false;
      if (ownedRetryStatus) hideStatus();
      if (holder.index == currentIndex) scheduleGalleryAutoAdvance(holder, item, galleryIndex);
    }
  }

  private boolean isGalleryImageReady(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex) {
    return isBoundGallery(holder, item) && holder.galleryIndex == mediaIndex && holder.galleryImageReadiness != null
      && holder.galleryImageReadiness.ready && holder.galleryImageReadiness.key.equals(galleryCacheKey(item, mediaIndex))
      && holder.galleryImageReadiness.key.equals(holder.cover.getTag()) && holder.cover.getDrawable() != null;
  }

  private boolean ownsGalleryImageRead(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex,
      NativeShortVideoGalleryImageReadiness readiness, long attempt) {
    return !destroying && isBoundGallery(holder, item) && holder.galleryIndex == mediaIndex
      && holder.galleryImageReadiness == readiness && readiness.attempt == attempt
      && readiness.key.equals(galleryCacheKey(item, mediaIndex)) && readiness.key.equals(holder.cover.getTag());
  }

  private boolean restoreGalleryImageFailureStatus() {
    if (!activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()
      || playbackToolbarOverlay != null || currentIndex < 0 || currentIndex >= videos.size() || pager.getCurrentItem() != currentIndex) return false;
    ShortVideoItem item = videos.get(currentIndex);
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (!isBoundGallery(holder, item)) return false;
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    NativeShortVideoGalleryImageReadiness readiness = holder.galleryImageReadiness;
    if (media == null || media.isVideo() || readiness == null
      || !readiness.key.equals(galleryCacheKey(item, holder.galleryIndex))) return false;
    if (readiness.loading && readiness.retrying && frameLoading.contains(readiness.key)) {
      showStatus("正在重试图片");
      readiness.retryStatusGeneration = statusGeneration;
      return true;
    }
    if (!readiness.failed) return false;
    showStatus("图片加载失败，点一下重试");
    return true;
  }

  private boolean restoreGalleryPlaybackStatus() {
    return restoreGalleryImageFailureStatus() || restoreGallerySegmentFailureStatus();
  }

  private boolean retryGalleryImagePlayback() {
    if (!activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()
      || playbackToolbarOverlay != null || currentIndex < 0 || currentIndex >= videos.size() || pager.getCurrentItem() != currentIndex) return false;
    ShortVideoItem item = videos.get(currentIndex);
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (!isBoundGallery(holder, item)) return false;
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    NativeShortVideoGalleryImageReadiness readiness = holder.galleryImageReadiness;
    if (media == null || media.isVideo() || readiness == null || !readiness.key.equals(galleryCacheKey(item, holder.galleryIndex))) return false;
    if (readiness.loading && readiness.retrying) {
      if (frameLoading.contains(readiness.key)) return true;
      readiness.loading = false;
      readiness.failed = true;
    }
    if (!readiness.failed) return false;
    readiness.failed = false;
    readiness.retrying = true;
    showStatus("正在重试图片");
    readiness.retryStatusGeneration = statusGeneration;
    loadGalleryImage(holder, item, holder.galleryIndex, 0);
    return true;
  }

  private void scheduleGalleryAutoAdvance(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex) {
    if (!isGalleryImageReady(holder, item, mediaIndex)) return;
    scheduleGalleryAutoAdvanceAfter(holder, item, mediaIndex, holder.galleryImageReadiness.remainingMs);
  }

  private void scheduleGalleryAutoAdvanceAfter(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex, long delayMs) {
    if (!feedPlayback.allowsAutomaticAdvance() || !activityResumed || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen() || playbackToolbarOverlay != null
      || !isGalleryImageReady(holder, item, mediaIndex) || holder.index != currentIndex || pager.getCurrentItem() != holder.index
      || (item.galleryItems.size() <= 1 && !autoNext)) return;
    if (flushGalleryContinuation()) return;
    if (galleryAutoAdvanceRunnable != null && galleryAutoAdvanceFeedIndex == holder.index && galleryAutoAdvanceMediaIndex == mediaIndex
      && galleryAutoAdvanceReadiness == holder.galleryImageReadiness) return;
    gallerySearchAdvancePause = null;
    cancelGalleryAutoAdvance();
    GalleryMedia media = galleryMediaAt(item, mediaIndex);
    if (media == null || media.isVideo()) return;
    galleryAutoAdvanceFeedIndex = holder.index;
    galleryAutoAdvanceMediaIndex = mediaIndex;
    galleryAutoAdvanceReadiness = holder.galleryImageReadiness;
    galleryAutoAdvanceReadiness.remainingMs = Math.max(0L, delayMs);
    galleryAutoAdvanceDueAtMs = SystemClock.uptimeMillis() + Math.max(0L, delayMs);
    galleryAutoAdvanceRunnable = new Runnable() {
      @Override public void run() {
        if (galleryAutoAdvanceRunnable != this) return;
        if (!feedPlayback.allowsAutomaticAdvance()) { cancelGalleryAutoAdvance(); return; }
        int feedIndex = galleryAutoAdvanceFeedIndex;
        int liveMediaIndex = galleryAutoAdvanceMediaIndex;
        ShortVideoHolder liveHolder = attachedHolders.get(feedIndex);
        if (liveHolder != holder || !isBoundGallery(liveHolder, item) || currentIndex != feedIndex || pager.getCurrentItem() != feedIndex || liveHolder.galleryIndex != liveMediaIndex
          || galleryMediaAt(item, liveMediaIndex) != media || !isGalleryImageReady(liveHolder, item, liveMediaIndex)) {
          cancelGalleryAutoAdvance();
          return;
        }
        galleryAutoAdvanceReadiness.remainingMs = 0L;
        galleryAutoAdvanceDueAtMs = SystemClock.uptimeMillis();
        if (!activityResumed || authorOverlay != null || commentsOpen() || feedSearchOpen() || playbackToolbarOverlay != null
          || liveHolder.touchActive || liveHolder.galleryScaling || liveHolder.galleryPanning
          || liveHolder.galleryDragActive || liveHolder.galleryDragSettling || liveHolder.galleryZoomScale > 1.001f) {
          mainHandler.postDelayed(this, 250L);
          return;
        }
        galleryAutoAdvanceRunnable = null;
        galleryAutoAdvanceFeedIndex = -1;
        galleryAutoAdvanceMediaIndex = -1;
        galleryAutoAdvanceDueAtMs = 0L;
        galleryAutoAdvanceReadiness = null;
        advanceGallerySequence(feedIndex, liveMediaIndex, "image");
      }
    };
    mainHandler.postDelayed(galleryAutoAdvanceRunnable, Math.max(0L, delayMs));
    refreshScreenAwake();
    Log.i(TAG, "gallery auto scheduled " + holder.index + " " + (mediaIndex + 1) + "/" + item.galleryItems.size());
  }
  private void resumeGalleryAutoAdvanceIfNeeded() {
    if (!feedPlayback.allowsAutomaticAdvance()) return;
    if (flushGalleryContinuation()) return;
    if (feedSearchOpen() || resumeGalleryAutoAdvanceAfterSearch()) return;
    if (currentIndex < 0 || currentIndex >= videos.size()) return;
    ShortVideoItem item = videos.get(currentIndex);
    if (!item.isGallery()) return;
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (holder == null) return;
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    if (media != null && !media.isVideo() && isGalleryImageReady(holder, item, holder.galleryIndex)) {
      scheduleGalleryAutoAdvance(holder, item, holder.galleryIndex);
    }
  }

  private void cancelGalleryAutoAdvance() {
    if (galleryAutoAdvanceRunnable != null && galleryAutoAdvanceReadiness != null)
      galleryAutoAdvanceReadiness.remainingMs = Math.max(0L, galleryAutoAdvanceDueAtMs - SystemClock.uptimeMillis());
    if (galleryAutoAdvanceRunnable != null) mainHandler.removeCallbacks(galleryAutoAdvanceRunnable);
    galleryAutoAdvanceRunnable = null;
    galleryAutoAdvanceFeedIndex = -1;
    galleryAutoAdvanceMediaIndex = -1;
    galleryAutoAdvanceDueAtMs = 0L;
    galleryAutoAdvanceReadiness = null;
    refreshScreenAwake();
  }

  private static final class GallerySearchAdvancePause {
    final java.lang.ref.WeakReference<ShortVideoHolder> holder;
    final String itemId;
    final String imageKey;
    final int mediaIndex;
    final long remainingMs;
    final boolean requested;
    boolean released;

    GallerySearchAdvancePause(ShortVideoHolder holder, String itemId, String imageKey, int mediaIndex, long remainingMs, boolean requested) {
      this.holder = new java.lang.ref.WeakReference<>(holder);
      this.itemId = itemId;
      this.imageKey = imageKey;
      this.mediaIndex = mediaIndex;
      this.remainingMs = remainingMs;
      this.requested = requested;
    }
  }

  private void invalidateGallerySearchAdvance(int index) {
    if (gallerySearchAdvancePause != null && (index != currentIndex || index < 0 || index >= videos.size()
      || !gallerySearchAdvancePause.itemId.equals(videos.get(index).id)
      || gallerySearchAdvancePause.holder.get() != attachedHolders.get(index))) gallerySearchAdvancePause = null;
  }

  private Runnable pauseGalleryAutoAdvanceForSearch() {
    if (currentIndex < 0 || currentIndex >= videos.size()) return null;
    ShortVideoItem item = videos.get(currentIndex);
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (!item.isGallery() || holder == null || !isBoundGallery(holder, item)) return null;
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    if (media == null || media.isVideo()) return null;
    GallerySearchAdvancePause previous = gallerySearchAdvancePause;
    boolean retained = previous != null && previous.holder.get() == holder && previous.itemId.equals(item.id)
      && previous.mediaIndex == holder.galleryIndex;
    boolean pending = galleryAutoAdvanceRunnable != null && galleryAutoAdvanceFeedIndex == currentIndex
      && galleryAutoAdvanceMediaIndex == holder.galleryIndex;
    boolean awaitingImage = holder.galleryImageReadiness != null && !holder.galleryImageReadiness.ready
      && holder.galleryImageReadiness.key.equals(galleryCacheKey(item, holder.galleryIndex));
    GallerySearchAdvancePause pause = new GallerySearchAdvancePause(holder, item.id, galleryCacheKey(item, holder.galleryIndex), holder.galleryIndex,
      retained ? previous.remainingMs : pending ? Math.max(0L, galleryAutoAdvanceDueAtMs - SystemClock.uptimeMillis())
        : awaitingImage ? holder.galleryImageReadiness.remainingMs : 0L,
      retained ? previous.requested : pending || awaitingImage);
    cancelGalleryAutoAdvance();
    gallerySearchAdvancePause = pause;
    return () -> {
      if (gallerySearchAdvancePause != pause) return;
      pause.released = true;
      if (!resumeGalleryAutoAdvanceAfterSearch()) resumeGalleryAutoAdvanceIfNeeded();
    };
  }

  private boolean resumeGalleryAutoAdvanceAfterSearch() {
    GallerySearchAdvancePause pause = gallerySearchAdvancePause;
    if (pause == null) return false;
    if (currentIndex < 0 || currentIndex >= videos.size() || !videos.get(currentIndex).id.equals(pause.itemId)
      || attachedHolders.get(currentIndex) != pause.holder.get() || pause.holder.get() == null
      || pause.holder.get().galleryIndex != pause.mediaIndex
      || !pause.imageKey.equals(galleryCacheKey(videos.get(currentIndex), pause.mediaIndex))) {
      gallerySearchAdvancePause = null;
      return false;
    }
    if (!pause.released || !pause.requested || feedSearchOpen() || !activityResumed
      || authorOverlay != null || commentsOpen() || playbackToolbarOverlay != null || isFinishing() || destroying) return true;
    gallerySearchAdvancePause = null;
    scheduleGalleryAutoAdvanceAfter(pause.holder.get(), videos.get(currentIndex), pause.mediaIndex, pause.remainingMs);
    return true;
  }

  private void advanceGallerySequence(int feedIndex, int mediaIndex, String source) {
    if (!feedPlayback.allowsAutomaticAdvance()) return;
    if ("video".equals(source) && (gallerySegmentPlayer == null || gallerySegmentPlayer != activePlayer
      || gallerySegmentFeedIndex != feedIndex || gallerySegmentMediaIndex != mediaIndex
      || gallerySegmentPlayer.getPlaybackState() != Player.STATE_ENDED || !feedPlayback.allowsAutomaticPlayback(gallerySegmentPlayer))) return;
    if (feedIndex < 0 || feedIndex >= videos.size() || currentIndex != feedIndex) return;
    ShortVideoItem item = videos.get(feedIndex);
    ShortVideoHolder holder = attachedHolders.get(feedIndex);
    if (!isBoundGallery(holder, item) || item.galleryItems.isEmpty() || holder.galleryIndex != mediaIndex) return;
    if (autoNext && mediaIndex == item.galleryItems.size() - 1) {
      beginGalleryContinuation(holder, item, mediaIndex);
      return;
    }
    if (item.galleryItems.size() <= 1) return;
    if (!activityResumed || authorOverlay != null || commentsOpen() || feedSearchOpen() || playbackToolbarOverlay != null) {
      if ("image".equals(source)) scheduleGalleryAutoAdvance(holder, item, mediaIndex);
      return;
    }
    int nextIndex = (mediaIndex + 1) % item.galleryItems.size();
    bindGallery(holder, item, nextIndex, 1);
    Log.i(TAG, "gallery auto " + source + " " + feedIndex + " " + (mediaIndex + 1) + "->" + (nextIndex + 1)
      + "/" + item.galleryItems.size());
  }

  private final class GalleryContinuation {
    final ShortVideoHolder holder;
    final ShortVideoItem item;
    final GalleryMedia media;
    final int feedIndex, mediaIndex;
    final ExoPlayer player;
    final MediaItem source;
    final long audioGeneration;
    boolean completed, resumeAfterPause;

    GalleryContinuation(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex) {
      this.holder = holder; this.item = item; this.feedIndex = holder.index; this.mediaIndex = mediaIndex;
      media = item.galleryItems.get(mediaIndex);
      player = media.isVideo() ? gallerySegmentPlayer : null;
      source = player == null ? null : player.getCurrentMediaItem();
      audioGeneration = feedPlayback.audioInterruptionGeneration();
    }

    boolean owns() {
      if (!feedPlayback.allowsAutomaticAdvance() || !autoNext || destroying || isFinishing() || currentIndex != feedIndex || pager.getCurrentItem() != feedIndex || !isBoundGallery(holder, item)
        || holder.galleryIndex != mediaIndex || mediaIndex >= item.galleryItems.size() || item.galleryItems.get(mediaIndex) != media
        || audioGeneration != feedPlayback.audioInterruptionGeneration()) return false;
      return player == null || (gallerySegmentPlayer == player && activePlayer == player && gallerySegmentFeedIndex == feedIndex
        && gallerySegmentMediaIndex == mediaIndex && player.getCurrentMediaItem() == source && player.getPlaybackState() == Player.STATE_ENDED);
    }

    void drive() {
      if (completed || !activityResumed || authorOverlay != null || commentsOpen() || feedSearchOpen() || playbackToolbarOverlay != null) return;
      if (holder.touchActive || holder.galleryScaling || holder.galleryPanning || holder.galleryDragActive || holder.galleryDragSettling || holder.galleryZoomScale > 1.001f) {
        cancelGalleryContinuation();
        return;
      }
      if (player != null && resumeAfterPause) { player.setPlayWhenReady(true); resumeAfterPause = false; }
      if (player != null && !player.getPlayWhenReady()) {
        cancelGalleryContinuation();
        return;
      }
      if (feedIndex + 1 < videos.size()) {
        completed = true;
        feedPaging.clearPendingAutoAdvance();
        hideStatus();
        pager.setCurrentItem(feedIndex + 1, true);
      } else if (hasMoreVideos && pendingFeedUrl != null && !pendingFeedUrl.trim().isEmpty()) {
        feedPaging.markPendingAutoAdvance(feedIndex);
        showStatus("正在加载下一条");
        loadMoreIfNeeded(feedIndex);
      } else {
        completed = true;
        feedPaging.clearPendingAutoAdvance();
        hideStatus();
        if (player != null) player.seekTo(0L);
        cancelGalleryContinuation();
        bindGallery(holder, item, 0, 1);
      }
    }
  }

  private boolean flushGalleryContinuation() {
    GalleryContinuation owner = galleryContinuation;
    if (owner == null) return false;
    if (!owner.owns()) { cancelGalleryContinuation(); return false; }
    owner.drive();
    return galleryContinuation == owner;
  }

  private void beginGalleryContinuation(ShortVideoHolder holder, ShortVideoItem item, int mediaIndex) {
    if (!feedPlayback.allowsAutomaticAdvance()) return;
    if (galleryContinuation == null || !galleryContinuation.owns()) galleryContinuation = new GalleryContinuation(holder, item, mediaIndex);
    flushGalleryContinuation();
  }

  private void pauseGalleryContinuation() {
    GalleryContinuation owner = galleryContinuation;
    if (owner != null && owner.owns() && owner.player != null) owner.resumeAfterPause = owner.player.getPlayWhenReady();
  }

  private void invalidateGalleryContinuation() {
    if (galleryContinuation != null && !galleryContinuation.owns()) cancelGalleryContinuation();
  }

  private void cancelGalleryContinuation() {
    GalleryContinuation owner = galleryContinuation;
    galleryContinuation = null;
    if (owner != null && feedPaging.isPendingAutoAdvance(owner.feedIndex)) feedPaging.clearPendingAutoAdvance();
  }

  private void prefetchGalleryMedia(ShortVideoItem item, int galleryIndex) {
    if (item == null || galleryIndex < 0 || galleryIndex >= item.galleryItems.size()) return;
    String key = galleryCacheKey(item, galleryIndex);
    if (frameCache.get(key) != null) return;
    GalleryMedia media = item.galleryItems.get(galleryIndex);
    requestFrame(key, () -> loadGalleryMediaFrame(media), null);
  }

  private Bitmap loadGalleryMediaFrame(GalleryMedia media) {
    if (media == null || media.url.length() == 0) return null;
    if (media.posterUrl.length() > 0) {
      Bitmap poster = loadBitmap(media.posterUrl, PLAYER_COVER_MAX_WIDTH, PLAYER_COVER_MAX_HEIGHT);
      if (poster != null) return poster;
    }
    return media.isVideo()
      ? extractFirstFrame(media.url)
      : loadBitmap(media.url, PLAYER_COVER_MAX_WIDTH, PLAYER_COVER_MAX_HEIGHT);
  }

  @Nullable
  private GalleryMedia galleryMediaAt(ShortVideoItem item, int index) {
    if (item == null || index < 0 || index >= item.galleryItems.size()) return null;
    return item.galleryItems.get(index);
  }

  private String galleryCacheKey(ShortVideoItem item, int galleryIndex) {
    GalleryMedia media = galleryMediaAt(item, galleryIndex);
    if (media == null) return "gallery:" + item.id.length() + ":" + item.id + ":" + galleryIndex + ":missing";
    return "gallery:" + item.id.length() + ":" + item.id + ":" + galleryIndex + ":" + (media.isVideo() ? "video" : "image")
      + ":" + media.url.length() + ":" + media.url + ":" + media.posterUrl.length() + ":" + media.posterUrl;
  }

  private boolean isViewingAuthorFeed() {
    if (!(currentScreen instanceof FeedScreenState)) return false;
    if (!navigationStack.isEmpty()
      && navigationStack.get(navigationStack.size() - 1) instanceof AuthorScreenState) return true;
    try {
      Uri uri = Uri.parse(pendingFeedUrl == null ? "" : pendingFeedUrl);
      return uri.getQueryParameter("author") != null && uri.getQueryParameter("author").trim().length() > 0;
    } catch (Exception ignored) {
      return false;
    }
  }

  private void clearPendingStageTap() {
    if (pendingStageTapRunnable != null) {
      mainHandler.removeCallbacks(pendingStageTapRunnable);
      pendingStageTapRunnable = null;
    }
    lastStageTapAt = 0;
    lastStageTapIndex = -1;
    pendingStageTapOwner = null;
  }

  private void activateLike(ShortVideoItem item, boolean showBurst) {
    activateLike(item, showBurst, Float.NaN, Float.NaN, true);
  }

  private void activateLike(ShortVideoItem item, boolean showBurst, float tapX, float tapY, boolean showStatus) {
    if (item == null || item.id.length() == 0) return;
    boolean wasLiked = isLiked(item);
    requestVideoAction(item, NativeShortVideoActionState.Type.LIKE, true, showStatus);
    if (showBurst) showLikeBurst(item, tapX, tapY);
    if (showStatus && wasLiked) showTransientStatus("已点赞");
  }

  private void toggleLike(ShortVideoItem item) {
    if (item == null || item.id.length() == 0) return;
    requestVideoAction(item, NativeShortVideoActionState.Type.LIKE, !isLiked(item), true);
  }

  private long displayLikes(ShortVideoItem item) {
    return item == null ? 0 : item.likes;
  }

  private boolean isLiked(ShortVideoItem item) {
    return item != null && actionPreferences.state().active(item.id, NativeShortVideoActionState.Type.LIKE, item.userLiked);
  }

  private void toggleCollected(ShortVideoItem item) {
    if (item == null || item.id.length() == 0) return;
    requestVideoAction(item, NativeShortVideoActionState.Type.COLLECT, !isCollected(item), true);
  }

  private long displayCollects(ShortVideoItem item) {
    return item == null ? 0 : item.collects;
  }

  private boolean isCollected(ShortVideoItem item) {
    return item != null && actionPreferences.state().active(item.id, NativeShortVideoActionState.Type.COLLECT, item.userCollected);
  }

  private void requestVideoAction(ShortVideoItem item, NativeShortVideoActionState.Type type, boolean active, boolean showStatus) {
    NativeShortVideoActionState.RequestResult request = actionPreferences.state().request(
      item.id, type, NativeShortVideoActionClient.serverAction(item, type), active
    );
    if (!request.accepted) {
      if (showStatus) showTransientStatus("待同步操作较多，本次未保存，请稍后重试");
      return;
    }
    actionPreferences.persist();
    refreshVisibleRails();
    if (showStatus) {
      String action = type == NativeShortVideoActionState.Type.LIKE ? (active ? "已点赞" : "已取消点赞") : (active ? "已收藏" : "已取消收藏");
      String pending = actionPreferences.state().pending(item.id, type) ? "，正在同步" : "";
      showTransientStatus(action + pending);
    }
    dispatchVideoAction(request.mutation);
  }
  private void syncPendingVideoActions(boolean announce) {
    if (actionPreferences.serverScope().length() == 0 || destroying) return;
    for (NativeShortVideoActionState.Stored stored : actionPreferences.state().snapshot()) {
      dispatchVideoAction(actionPreferences.state().resume(stored.videoId, stored.type));
    }
    if (announce && actionPreferences.state().pendingCount() > 0) showTransientStatus("正在同步 " + actionPreferences.state().pendingCount() + " 项本机互动");
  }

  private void dispatchVideoAction(@Nullable NativeShortVideoActionState.Mutation mutation) {
    if (mutation == null || destroying || actionPreferences.serverScope().length() == 0) return;
    String endpoint = NativeShortVideoActionClient.endpoint(actionPreferences.serverScope(), mutation.videoId, mutation.type);
    if (endpoint.length() == 0) return;
    executor.execute(() -> {
      try {
        JSONObject payload = new JSONObject();
        payload.put("active", mutation.active);
        JSONObject data = requestJson(endpoint, "PUT", payload);
        mainHandler.post(() -> {
          if (destroying || isFinishing()) return;
          applyVideoActionSuccess(mutation, data);
        });
      } catch (Exception error) {
        mainHandler.post(() -> {
          if (destroying || isFinishing()) return;
          applyVideoActionFailure(mutation);
        });
      }
    });
  }

  private void applyVideoActionSuccess(NativeShortVideoActionState.Mutation mutation, JSONObject data) {
    JSONObject updated = data == null ? null : data.optJSONObject("video");
    JSONObject updatedActions = updated == null ? null : updated.optJSONObject("actions");
    boolean active = updatedActions != null
      ? updatedActions.optBoolean(mutation.type == NativeShortVideoActionState.Type.LIKE ? "liked" : "collected", mutation.active)
      : data != null && data.optBoolean("active", mutation.active);
    NativeShortVideoActionState.Completion completion = actionPreferences.state().completeSuccess(mutation, active);
    if (!completion.accepted) return;
    applyServerActionSnapshot(mutation.videoId, updated, mutation.type, active);
    actionPreferences.clearAcknowledged(videos);
    actionPreferences.persist();
    refreshVisibleRails();
    dispatchVideoAction(completion.next);
  }

  private void applyVideoActionFailure(NativeShortVideoActionState.Mutation mutation) {
    NativeShortVideoActionState.Completion completion = actionPreferences.state().completeFailure(mutation);
    if (!completion.accepted) return;
    actionPreferences.persist();
    refreshVisibleRails();
    if (completion.rolledBack) {
      String label = mutation.type == NativeShortVideoActionState.Type.LIKE ? "点赞" : "收藏";
      boolean pending = actionPreferences.state().pending(mutation.videoId, mutation.type);
      showTransientStatus(label + "未同步，已恢复服务器状态" + (pending ? "，将稍后重试" : ""));
    }
    dispatchVideoAction(completion.next);
  }

  private void applyServerActionSnapshot(String videoId, @Nullable JSONObject updated, NativeShortVideoActionState.Type type, boolean fallbackActive) {
    NativeShortVideoActionSnapshots.Snapshot snapshot = actionSnapshots.acceptAction(
      videoId, NativeShortVideoActionResponse.snapshot(updated, type, fallbackActive)
    );
    if (snapshot == null) return;
    acknowledgedActionResult.accept(videoId, NativeShortVideoActionResponse.snapshot(updated, type, fallbackActive));
    feedReader.clear();
    applyCanonicalActionSnapshots();
  }

  private void applyCanonicalActionSnapshots() {
    NativeShortVideoActionModels.applyAll(actionSnapshots, videos, currentScreen, navigationStack);
  }

  private void acceptServerActionSnapshots(List<ShortVideoItem> items, long requestRevision) {
    if (items == null) return;
    actionSnapshots.acceptFeed(items, requestRevision);
    applyCanonicalActionSnapshots();
  }

  private void applyCanonicalActionSnapshots(@Nullable ScreenState screen) {
    NativeShortVideoActionModels.apply(actionSnapshots, screen);
  }

  private String videoInteractionKey(ShortVideoItem item) {
    if (item == null) return "";
    if (item.id.length() > 0) return item.id;
    if (item.awemeId.length() > 0) return "aweme:" + item.awemeId;
    if (item.streamUrl.length() > 0) return "stream:" + item.streamUrl;
    return "";
  }

  private String authorInteractionKey(ShortVideoItem item) {
    if (item == null) return "";
    if (item.authorSecUid.length() > 0) return "sec:" + item.authorSecUid;
    if (item.authorUid.length() > 0) return "uid:" + item.authorUid;
    if (item.authorUniqueId.length() > 0) return "unique:" + item.authorUniqueId;
    if (item.author.length() > 0) return "name:" + item.author;
    return "";
  }

  private boolean isFollowingAuthor(ShortVideoItem item) {
    return item != null && item.authorFollowing;
  }

  private void toggleFollowingAuthor(ShortVideoItem item, @Nullable Runnable onChange) {
    String key = authorInteractionKey(item);
    if (key.length() == 0) {
      showTransientStatus("这个视频没有作者信息");
      return;
    }
    String endpoint = authorFollowEndpoint(item);
    if (endpoint.length() == 0) {
      showTransientStatus("关注状态暂时无法同步");
      return;
    }
    if (!pendingAuthorFollowKeys.add(key)) return;
    boolean wasFollowing = isFollowingAuthor(item);
    boolean nextFollowing = !wasFollowing;
    applyAuthorFollowingState(item, nextFollowing);
    if (onChange != null) onChange.run();
    refreshVisibleRails();
    executor.execute(() -> {
      try {
        JSONObject payload = new JSONObject();
        payload.put("active", nextFollowing);
        JSONObject data = requestJson(endpoint, "PUT", payload);
        boolean following = data.optBoolean("active", nextFollowing);
        mainHandler.post(() -> {
          pendingAuthorFollowKeys.remove(key);
          applyAuthorFollowingState(item, following);
          if (onChange != null) onChange.run();
          refreshVisibleRails();
          showTransientStatus(following ? "已关注 " + displayAuthor(item) : "已取关 " + displayAuthor(item));
        });
      } catch (Exception error) {
        mainHandler.post(() -> {
          pendingAuthorFollowKeys.remove(key);
          applyAuthorFollowingState(item, wasFollowing);
          if (onChange != null) onChange.run();
          refreshVisibleRails();
          showTransientStatus("关注状态保存失败");
        });
      }
    });
  }

  private void applyAuthorFollowingState(ShortVideoItem item, boolean following) {
    String key = authorInteractionKey(item);
    item.authorFollowing = following;
    for (ShortVideoItem candidate : videos) {
      if (key.equals(authorInteractionKey(candidate))) candidate.authorFollowing = following;
    }
    if (following) followedAuthorKeys.add(key);
    else followedAuthorKeys.remove(key);
    persistVideoInteractionKeys(PREF_FOLLOWED_AUTHOR_KEYS, followedAuthorKeys);
  }

  private String authorFollowEndpoint(ShortVideoItem item) {
    if (item == null || apiBaseUrl == null) return "";
    String target = item.authorId.length() > 0 ? item.authorId : item.authorSecUid;
    if (target.length() == 0) return "";
    String base = apiBaseUrl.trim();
    while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
    return base.length() == 0 ? "" : base + "/api/short-videos/authors/" + Uri.encode(target) + "/follow";
  }

  private JSONObject requestJson(String endpoint, String method, @Nullable JSONObject payload) throws Exception {
    HttpURLConnection connection = null;
    try {
      connection = (HttpURLConnection) new URL(endpoint).openConnection();
      connection.setRequestMethod(method);
      connection.setConnectTimeout(8000);
      connection.setReadTimeout(12000);
      connection.setRequestProperty("Accept", "application/json");
      if (payload != null) {
        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        connection.setFixedLengthStreamingMode(bytes.length);
        connection.getOutputStream().write(bytes);
      }
      int status = connection.getResponseCode();
      String body = NativeShortVideoHttpResponse.readUtf8(connection, status >= 200 && status < 300);
      JSONObject data = body.length() > 0 ? new JSONObject(body) : new JSONObject();
      if (status < 200 || status >= 300) {
        String message = data.optString("error", "");
        throw new Exception(message.length() > 0 ? message : "请求失败");
      }
      return data;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  private void bindFollowButton(TextView button, ShortVideoItem item) {
    if (button == null) return;
    boolean following = isFollowingAuthor(item);
    button.setText(following ? "已关注" : "已取关");
    button.setTextColor(following ? 0xFF161823 : Color.WHITE);
    button.setBackground(roundedDrawable(following ? 0xFFEFF1F5 : 0xFFFE2C55, dp(8)));
    button.setContentDescription((following ? "取消关注 " : "关注 ") + displayAuthor(item));
  }

  private void showLikeBurst(ShortVideoItem item, float tapX, float tapY) {
    ShortVideoHolder holder = null;
    if (currentIndex >= 0 && currentIndex < videos.size() && isSameVideo(videos.get(currentIndex), item)) {
      holder = attachedHolders.get(currentIndex);
    }
    if (holder == null) {
      for (ShortVideoHolder candidate : attachedHolders.values()) {
        if (candidate.index >= 0 && candidate.index < videos.size() && isSameVideo(videos.get(candidate.index), item)) {
          holder = candidate;
          break;
        }
      }
    }
    if (holder == null) return;
    ImageView burst = holder.likeBurst;
    burst.animate().cancel();
    int burstSize = dp(116);
    int[] rootLocation = new int[2];
    holder.itemView.getLocationOnScreen(rootLocation);
    float centerX = Float.isNaN(tapX) ? holder.itemView.getWidth() / 2f : tapX - rootLocation[0];
    float centerY = Float.isNaN(tapY) ? holder.itemView.getHeight() / 2f : tapY - rootLocation[1];
    FrameLayout.LayoutParams burstParams = (FrameLayout.LayoutParams) burst.getLayoutParams();
    burstParams.gravity = Gravity.TOP | Gravity.LEFT;
    burstParams.leftMargin = Math.round(Math.max(0f, Math.min(holder.itemView.getWidth() - burstSize, centerX - burstSize / 2f)));
    burstParams.topMargin = Math.round(Math.max(0f, Math.min(holder.itemView.getHeight() - burstSize, centerY - burstSize / 2f)));
    burst.setLayoutParams(burstParams);
    burst.setTranslationX(0f);
    burst.setTranslationY(0f);
    burst.setRotation((((int) (centerX + centerY)) & 1) == 0 ? -10f : 10f);
    Log.i(TAG, "like burst tap=" + Math.round(tapX) + "," + Math.round(tapY)
      + " local=" + Math.round(centerX) + "," + Math.round(centerY)
      + " root=" + holder.itemView.getWidth() + "x" + holder.itemView.getHeight());
    burst.setVisibility(View.VISIBLE);
    burst.setAlpha(0f);
    burst.setScaleX(0.62f);
    burst.setScaleY(0.62f);
    burst.animate()
      .alpha(1f)
      .scaleX(1.12f)
      .scaleY(1.12f)
      .setStartDelay(0)
      .setDuration(120)
      .withEndAction(() -> burst.animate()
        .alpha(0f)
        .scaleX(1.34f)
        .scaleY(1.34f)
        .setStartDelay(160)
        .setDuration(260)
        .withEndAction(() -> {
          burst.setVisibility(View.GONE);
          burst.setRotation(0f);
        })
        .start())
      .start();
  }

  private void resetLikeBurst(ShortVideoHolder holder) {
    holder.likeBurst.animate().cancel();
    holder.likeBurst.setVisibility(View.GONE);
    holder.likeBurst.setAlpha(0f);
    holder.likeBurst.setScaleX(0.62f);
    holder.likeBurst.setScaleY(0.62f);
    holder.likeBurst.setRotation(0f);
  }

  private void setControlsHidden(boolean hidden, boolean showToast) {
    if (controlsHidden == hidden && !showToast) return;
    controlsHidden = hidden;
    for (ShortVideoHolder holder : attachedHolders.values()) applyControlsVisibility(holder);
    if (showToast) showTransientStatus(hidden ? "已清屏，点一下恢复控件" : "已显示控件");
  }

  private void applyControlsVisibility(ShortVideoHolder holder) {
    int visibility = controlsHidden ? View.GONE : View.VISIBLE;
    ShortVideoItem item = holder.index >= 0 && holder.index < videos.size() ? videos.get(holder.index) : null;
    boolean gallery = item != null && item.isGallery();
    boolean singleLivePhoto = gallery && item.isSingleLivePhoto();
    int galleryCount = gallery ? item.galleryItems.size() : 0;
    holder.caption.setVisibility(visibility);
    holder.rail.setVisibility(visibility);
    holder.progressTouch.setVisibility(gallery ? View.GONE : visibility);
    holder.galleryCounter.setVisibility(gallery && !singleLivePhoto && !controlsHidden ? View.VISIBLE : View.GONE);
    holder.galleryProgress.setVisibility(gallery && !singleLivePhoto && !controlsHidden && galleryCount > 1 && galleryCount <= 12
      ? View.VISIBLE
      : View.GONE);
    ExoPlayer visiblePlayer = gallery && gallerySegmentFeedIndex == holder.index
      ? gallerySegmentPlayer
      : playerCache.get(holder.index);
    syncPlayIndicator(holder.index, visiblePlayer);
    if (topSearchButton != null) topSearchButton.setVisibility(visibility);
    if (topBackButton != null) topBackButton.setVisibility(visibility);
    if (controlsHidden) hideSeekPreview(holder, false);
  }

  private void syncPlayIndicator(int index, @Nullable ExoPlayer player) {
    refreshScreenAwake();
    ShortVideoHolder holder = attachedHolders.get(index);
    if (holder == null) return;
    boolean paused = !controlsHidden
      && currentIndex == index
      && player != null
      && player.getPlaybackState() == Player.STATE_READY
      && !player.getPlayWhenReady();
    holder.playIndicator.animate().cancel();
    holder.playIndicator.setVisibility(paused ? View.VISIBLE : View.GONE);
    holder.playIndicator.setAlpha(paused ? 1f : 0f);
    holder.playIndicator.setScaleX(1f);
    holder.playIndicator.setScaleY(1f);
  }

  private void startSystemInfoUpdates() {
    if (systemInfoRunnable != null) mainHandler.removeCallbacks(systemInfoRunnable);
    systemInfoRunnable = new Runnable() {
      @Override
      public void run() {
        updateSystemInfo();
        mainHandler.postDelayed(this, 30000);
      }
    };
    mainHandler.post(systemInfoRunnable);
  }

  private void stopSystemInfoUpdates() {
    if (systemInfoRunnable != null) {
      mainHandler.removeCallbacks(systemInfoRunnable);
      systemInfoRunnable = null;
    }
  }

  private void updateSystemInfo() {
    if (topInfoView == null) return;
    String time = new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date());
    int battery = -1;
    try {
      BatteryManager manager = (BatteryManager) getSystemService(BATTERY_SERVICE);
      if (manager != null) battery = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
    } catch (Exception ignored) {}
    topInfoView.setText(battery >= 0 ? time + "  " + battery + "%" : time);
  }

  private void startProgressUpdates() {
    if (progressRunnable != null) mainHandler.removeCallbacks(progressRunnable);
    progressRunnable = new Runnable() {
      @Override
      public void run() {
        updateActiveProgress();
        if (activePlayer != null && currentIndex >= 0) {
          mainHandler.postDelayed(this, activePlayer.isPlaying() ? 250 : 600);
        }
      }
    };
    mainHandler.post(progressRunnable);
  }

  private void stopProgressUpdates() {
    if (progressRunnable != null) {
      mainHandler.removeCallbacks(progressRunnable);
      progressRunnable = null;
    }
  }

  private void updateActiveProgress() {
    refreshScreenAwake();
    if (hasOwnedProgressSeek()) return;
    if (currentIndex < 0) return;
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (holder == null || activePlayer == null) return;
    long duration = progressDuration(activePlayer);
    long position = activePlayer.getCurrentPosition();
    float ratio = duration > 0 ? Math.max(0f, Math.min(1f, position / (float) duration)) : 0f;
    holder.progressFill.setScaleX(ratio);
    holder.progressTrack.setAlpha(duration > 0 ? 1f : 0f);
  }

  private void resetHolderProgress(ShortVideoHolder holder) {
    holder.progressFill.setScaleX(0f);
    holder.progressTrack.setAlpha(0f);
    hideSeekPreview(holder, false);
  }

  private boolean seekActivePlayerFromTouch(View view, MotionEvent event) {
    if (event == null) return true;
    int action = event.getActionMasked();
    if (action == MotionEvent.ACTION_DOWN) cancelProgressSeek();
    if (action == MotionEvent.ACTION_CANCEL) { cancelProgressSeek(); return true; }
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (activePlayer == null || currentIndex < 0 || currentIndex >= videos.size() || holder == null
      || holder.index != currentIndex || holder.progressTouch != view || !activityResumed
      || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()) {
      cancelProgressSeek();
      return true;
    }
    String itemId = videos.get(currentIndex).id;
    if (action == MotionEvent.ACTION_DOWN) {
      long duration = progressDuration(activePlayer);
      if (duration <= 0) return true;
      progressSeekSession.begin(view, activePlayer, progressSeekSourceOwner(activePlayer), itemId, event.getPointerId(0),
        feedPlayback.audioInterruptionGeneration(), event.getX(0));
      progressSeekHolder = holder;
      setParentInterceptDisallowed(view, true);
    }
    if (!ownsProgressSeek(view)) {
      cancelProgressSeek();
      return true;
    }
    if (action == MotionEvent.ACTION_POINTER_DOWN) return true;
    if (action == MotionEvent.ACTION_POINTER_UP
      && event.getPointerId(event.getActionIndex()) != progressSeekSession.pointerId()) return true;
    if (action != MotionEvent.ACTION_DOWN && action != MotionEvent.ACTION_MOVE
      && action != MotionEvent.ACTION_UP && action != MotionEvent.ACTION_POINTER_UP) return true;
    int pointerIndex = event.findPointerIndex(progressSeekSession.pointerId());
    if (pointerIndex < 0) { cancelProgressSeek(); return true; }
    progressSeekSession.move(event.getX(pointerIndex));
    if (action == MotionEvent.ACTION_MOVE) { scheduleProgressSeekFrame(view); return true; }
    clearProgressSeekFrame();
    applyProgressSeek(view, action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_POINTER_UP);
    return true;
  }

  private Object progressSeekSourceOwner(ExoPlayer player) {
    return player == gallerySegmentPlayer ? player.getCurrentMediaItem() : playbackFallback.bindingOwner(player);
  }

  private void clearProgressDuration() {
    progressDurationPlayer = null;
    progressDurationSource = null;
    progressDurationMs = 0L;
  }

  private long progressDuration(ExoPlayer player) {
    Object source = progressSeekSourceOwner(player);
    if (progressDurationPlayer != player || progressDurationSource != source) {
      progressDurationPlayer = player;
      progressDurationSource = source;
      progressDurationMs = 0L;
    }
    long liveDuration = player.getDuration();
    if (source != null && liveDuration > 0) progressDurationMs = liveDuration;
    return liveDuration > 0 ? liveDuration : progressDurationMs;
  }

  private boolean ownsProgressSeek(View view) {
    if (activePlayer == null || currentIndex < 0 || currentIndex >= videos.size() || pager.getCurrentItem() != currentIndex || !activityResumed
      || destroying || isFinishing() || authorOverlay != null || commentsOpen() || feedSearchOpen()) return false;
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (holder == null || holder != progressSeekHolder || holder.index != currentIndex || holder.progressTouch != view
      || (!videos.get(currentIndex).isGallery() && playerCache.get(currentIndex) != activePlayer)) return false;
    return progressSeekSession.owns(view, activePlayer, progressSeekSourceOwner(activePlayer), videos.get(currentIndex).id,
      feedPlayback.audioInterruptionGeneration());
  }

  private boolean hasOwnedProgressSeek() {
    Object view = progressSeekSession.view();
    return view instanceof View && ownsProgressSeek((View) view);
  }

  private void scheduleProgressSeekFrame(View view) {
    if (progressSeekFrame != null) return;
    Object owner = progressSeekSession.owner();
    progressSeekFrame = new Runnable() {
      @Override public void run() {
        if (progressSeekFrame != this) return;
        progressSeekFrame = null;
        if (progressSeekSession.owner() != owner || !ownsProgressSeek(view)) { cancelProgressSeek(); return; }
        applyProgressSeek(view, false);
      }
    };
    view.postOnAnimation(progressSeekFrame);
  }

  private void clearProgressSeekFrame() {
    Runnable frame = progressSeekFrame;
    progressSeekFrame = null;
    Object view = progressSeekSession.view();
    if (frame != null && view instanceof View) ((View) view).removeCallbacks(frame);
  }

  private void applyProgressSeek(View view, boolean finished) {
    if (!ownsProgressSeek(view)) { cancelProgressSeek(); return; }
    long duration = progressDuration(activePlayer);
    if (duration <= 0) {
      cancelProgressSeek();
      return;
    }
    float width = Math.max(1f, view.getWidth());
    float ratio = Math.max(0f, Math.min(1f, progressSeekSession.x() / width));
    long targetPosition = Math.max(0, Math.min(duration - 1, (long) (duration * ratio)));
    activePlayer.seekTo(targetPosition);
    progressSeekHolder.progressFill.setScaleX(targetPosition / (float) duration);
    progressSeekHolder.progressTrack.setAlpha(1f);
    showSeekPreview(progressSeekHolder, targetPosition, duration, finished);
    if (finished) finishProgressSeek(false);
  }

  private void cancelProgressSeek() {
    finishProgressSeek(true);
  }

  private void finishProgressSeek(boolean hidePreview) {
    clearProgressSeekFrame();
    Object view = progressSeekSession.view();
    if (view instanceof View) setParentInterceptDisallowed((View) view, false);
    if (hidePreview) hideSeekPreview(progressSeekHolder, false);
    progressSeekSession.cancel();
    progressSeekHolder = null;
  }

  private void showSeekPreview(ShortVideoHolder holder, long position, long duration, boolean scheduleHide) {
    if (holder == null) return;
    if (holder.hideSeekPreviewRunnable != null) {
      mainHandler.removeCallbacks(holder.hideSeekPreviewRunnable);
      holder.hideSeekPreviewRunnable = null;
    }
    holder.progressTime.animate().cancel();
    holder.progressTime.setAlpha(1f);
    holder.progressTime.setText(formatPlaybackTime(position) + " / " + formatPlaybackTime(duration));
    holder.progressTime.setVisibility(controlsHidden ? View.GONE : View.VISIBLE);
    if (!scheduleHide) return;
    holder.hideSeekPreviewRunnable = () -> hideSeekPreview(holder, true);
    mainHandler.postDelayed(holder.hideSeekPreviewRunnable, 1800);
  }

  private void hideSeekPreview(ShortVideoHolder holder, boolean animate) {
    if (holder == null) return;
    if (holder.hideSeekPreviewRunnable != null) {
      mainHandler.removeCallbacks(holder.hideSeekPreviewRunnable);
      holder.hideSeekPreviewRunnable = null;
    }
    if (!animate || holder.progressTime.getVisibility() != View.VISIBLE) {
      holder.progressTime.setVisibility(View.GONE);
      holder.progressTime.setAlpha(1f);
      return;
    }
    holder.progressTime.animate()
      .alpha(0f)
      .setDuration(140)
      .withEndAction(() -> {
        holder.progressTime.setVisibility(View.GONE);
        holder.progressTime.setAlpha(1f);
      })
      .start();
  }

  private void setParentInterceptDisallowed(View view, boolean disallow) {
    if (view != null && view.getParent() != null) {
      view.getParent().requestDisallowInterceptTouchEvent(disallow);
    }
  }

  private void loadMoreIfNeeded(int index) {
    if (loadingMoreVideos || !hasMoreVideos || pendingFeedUrl == null || pendingFeedUrl.trim().isEmpty()) return;
    if (videos.size() - index > 4) return;
    NativeShortVideoFeedPaging.Request request = feedPaging.beginLoadMore(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
    if (request == null) return;
    loadingMoreVideos = true;
    String feedUrl = pagedFeedUrl(pendingFeedUrl, nextFeedOffset, nextFeedCursor, FEED_PAGE_LIMIT);
    long actionRevision = actionSnapshots.revision();
    Log.i(TAG, "load more offset=" + nextFeedOffset + " cursor=" + (nextFeedCursor.length() > 0));
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(feedUrl, token);
      mainHandler.post(() -> {
        if (!token.isCurrent()) return;
        boolean resumeAutoAdvance = galleryContinuation == null && feedPaging.isPendingAutoAdvance(index);
        NativeShortVideoFeedPaging.Completion completion = feedPaging.complete(request, result);
        if (completion == NativeShortVideoFeedPaging.Completion.STALE) return;
        loadingMoreVideos = feedPaging.isLoading();
        if (completion == NativeShortVideoFeedPaging.Completion.FAILED) {
          if (galleryContinuation != null) { cancelGalleryContinuation(); hideStatus(); }
          showFeedReadRetry(result == null ? "短视频服务暂时不可用，请重试" : result.publicMessage(), () -> {
            if (!token.isCurrent() || currentIndex < 0) return;
            if (resumeAutoAdvance && canAdvanceAfterEnded(index)) feedPaging.markPendingAutoAdvance(index);
            loadMoreIfNeeded(currentIndex);
          });
          return;
        }
        FeedPage page = result.value;
        acceptServerActionSnapshots(page.items, actionRevision);
        nextFeedOffset = page.nextOffset();
        nextFeedCursor = page.nextCursor;
        hasMoreVideos = page.hasMore;
        Set<String> seen = new HashSet<>();
        for (ShortVideoItem video : videos) seen.add(video.id);
        int inserted = 0;
        for (ShortVideoItem item : page.items) {
          if (seen.contains(item.id)) continue;
          seen.add(item.id);
          videos.add(item);
          inserted++;
        }
        actionPreferences.reconcile(videos);
        syncPendingVideoActions(false);
        if (inserted > 0) {
          adapter.notifyItemRangeInserted(videos.size() - inserted, inserted);
          prepareAround(currentIndex);
          preparePlayersAround(currentIndex);
          scheduleVideoPrefetch(currentIndex);
        }
        if (!flushGalleryContinuation()) {
          NativeShortVideoFeedAutoAdvance.Action autoAdvance = NativeShortVideoFeedAutoAdvance.resolve(
            feedPaging,
            index,
            currentIndex,
            videos.size()
          );
          if (autoAdvance == NativeShortVideoFeedAutoAdvance.Action.ADVANCE && canAdvanceAfterEnded(index)) {
            hideStatus();
            pager.setCurrentItem(index + 1, true);
          } else if (autoAdvance == NativeShortVideoFeedAutoAdvance.Action.END) {
            hideStatus();
            advanceAfterEnded(index);
          } else if (autoAdvance == NativeShortVideoFeedAutoAdvance.Action.LOAD_MORE) {
            showStatus("正在加载下一条");
            loadMoreIfNeeded(index);
          }
        }
        Log.i(TAG, "loaded more inserted=" + inserted + " nextOffset=" + nextFeedOffset + " nextCursor=" + (nextFeedCursor.length() > 0) + " hasMore=" + hasMoreVideos);
      });
    });
  }

  private void confirmDeleteVideo(ShortVideoItem item, boolean group) {
    if (item == null || item.id.length() == 0) {
      showTransientStatus("没有可删除的视频记录");
      return;
    }
    String url = deleteVideoUrl(item, group);
    deleteController.confirmDelete(item.id, item.title, group, url, apiBase());
  }

  private void applyCommittedDelete(DeleteResult result, boolean group) {
    Set<String> ids = result.ids;
    if (ids.isEmpty()) {
      showTransientStatus("删除完成");
      return;
    }

    List<ShortVideoItem> before = new ArrayList<>(videos);
    int oldIndex = currentIndex >= 0 ? currentIndex : (pager == null ? 0 : pager.getCurrentItem());
    ShortVideoItem target = nextVideoAfterDelete(before, ids, oldIndex);

    releaseAllPlayers();
    attachedHolders.clear();
    feedPaging.clearPendingAutoAdvance();
    loadingMoreVideos = false;
    actionPreferences.clearDeleted(before, ids);
    for (String id : ids) actionSnapshots.remove(id);
    videos.clear();
    for (ShortVideoItem item : before) {
      if (!ids.contains(item.id)) videos.add(item);
    }
    purgeDeletedFromNavigationStack(ids);
    adapter.notifyDataSetChanged();

    int deletedCount = Math.max(result.count, before.size() - videos.size());
    String message = group
      ? "已删除 " + Math.max(1, deletedCount) + " 条"
      : "已删除";
    if (!result.cleanupPending() && result.deletedFiles > 0) message += "，" + result.deletedFiles + " 个文件";

    if (videos.isEmpty()) {
      currentIndex = -1;
      currentScreen = captureFeedScreen();
      if (hasMoreVideos && pendingFeedUrl != null && pendingFeedUrl.trim().length() > 0) {
        showStatus("正在读取下一批短视频");
        loadFeedAsync(pagedFeedUrl(pendingFeedUrl, nextFeedOffset, nextFeedCursor, FEED_PAGE_LIMIT), 0);
      } else {
        showTransientStatus(message);
      }
      return;
    }

    int targetIndex = target == null ? Math.max(0, Math.min(oldIndex, videos.size() - 1)) : findVideoIndex(videos, target.id);
    if (targetIndex < 0) targetIndex = Math.max(0, Math.min(oldIndex, videos.size() - 1));
    currentScreen = captureFeedScreen();
    startPlaybackAt(targetIndex);
    showTransientStatus(message);
  }

  @Nullable
  private ShortVideoItem nextVideoAfterDelete(List<ShortVideoItem> source, Set<String> deletedIds, int oldIndex) {
    int start = Math.max(0, Math.min(oldIndex, source.size() - 1));
    for (int i = start + 1; i < source.size(); i++) {
      ShortVideoItem item = source.get(i);
      if (!deletedIds.contains(item.id)) return item;
    }
    for (int i = start - 1; i >= 0; i--) {
      ShortVideoItem item = source.get(i);
      if (!deletedIds.contains(item.id)) return item;
    }
    return null;
  }

  private void purgeDeletedFromNavigationStack(Set<String> deletedIds) {
    if (deletedIds.isEmpty()) return;
    for (ScreenState screen : navigationStack) purgeDeletedFromScreen(screen, deletedIds);
    purgeDeletedFromScreen(currentScreen, deletedIds);
  }

  private void purgeDeletedFromScreen(@Nullable ScreenState screen, Set<String> deletedIds) {
    if (screen instanceof FeedScreenState) {
      ((FeedScreenState) screen).items.removeIf(item -> deletedIds.contains(item.id));
    } else if (screen instanceof AuthorScreenState) {
      AuthorScreenState authorScreen = (AuthorScreenState) screen;
      if (authorScreen.page != null) authorScreen.page.items.removeIf(item -> deletedIds.contains(item.id));
      if (authorScreen.currentItem != null && deletedIds.contains(authorScreen.currentItem.id)) {
        authorScreen.currentItem = authorScreen.page != null && !authorScreen.page.items.isEmpty()
          ? authorScreen.page.items.get(0)
          : authorScreen.seed;
      }
    }
  }

  private String deleteVideoUrl(ShortVideoItem item, boolean group) {
    if (item == null || item.id.length() == 0) return "";
    String base = apiBase();
    if (base.length() == 0) base = baseFromUrl(item.streamUrl);
    if (base.length() == 0) return "";
    Uri.Builder builder = Uri.parse(base).buildUpon()
      .appendPath("api")
      .appendPath("short-videos")
      .appendPath("videos")
      .appendPath(item.id);
    if (group) builder.appendQueryParameter("scope", "group");
    return builder.build().toString();
  }

  private String apiBase() {
    String base = baseFromUrl(pendingFeedUrl);
    if (base.length() > 0) return base;
    base = baseFromUrl(apiBaseUrl);
    if (base.length() > 0) return base;
    String rawBase = apiBaseUrl == null ? "" : apiBaseUrl.trim();
    if (rawBase.startsWith("http://") || rawBase.startsWith("https://")) return rawBase.replaceAll("/$", "");
    return "";
  }

  private void prepareAround(int index) {
    for (int i = index - 1; i <= index + 1; i++) {
      if (i != index) ensurePlayerViewAt(i);
      bindFrame(i);
    }
    if (pager.getScrollState() == ViewPager2.SCROLL_STATE_IDLE) prepareStandby(index + feedDirection);
    // ViewPager2 requests another full page as soon as a drag starts. Inflate
    // one unbound holder between gestures, never on the touch/animation path.
    View child = pager.getChildAt(0);
    if (child instanceof RecyclerView && videos.size() > 3) {
      RecyclerView recycler = (RecyclerView) child;
      recycler.postDelayed(() -> {
        if (!playbackPageVisible() || pager.getCurrentItem() != index
          || recycler.getScrollState() != RecyclerView.SCROLL_STATE_IDLE || stageTouchHolder != null) return;
        RecyclerView.RecycledViewPool pool = recycler.getRecycledViewPool();
        if (pool.getRecycledViewCount(0) == 0) pool.putRecycledView(adapter.createViewHolder(recycler, 0));
      }, 180);
    }
  }

  private void schedulePrepareAround(int index, long delayMs) {
    if (pendingPrepareRunnable != null) mainHandler.removeCallbacks(pendingPrepareRunnable);
    PlaybackRequest request = selectedPlaybackRequest;
    pendingPrepareRunnable = new Runnable() {
      @Override public void run() {
        if (pendingPrepareRunnable != this) return;
        pendingPrepareRunnable = null;
        if (request == null || selectedPlaybackRequest != request || !isSelectedPlaybackItem(index, request.item) || !playbackPageVisible()) return;
        framePrefetchEnabled = true;
        prepareAround(index);
      }
    };
    mainHandler.postDelayed(pendingPrepareRunnable, delayMs);
  }

  private void bindFrame(int index) {
    if (destroying || index < 0 || index >= videos.size()) return;
    ShortVideoHolder holder = attachedHolders.get(index);
    ShortVideoItem item = videos.get(index);
    if (item.isGallery()) {
      if (holder != null) bindGallery(holder, item, galleryPositions.getOrDefault(item.id, 0), 0);
      else prefetchGalleryMedia(item, galleryPositions.getOrDefault(item.id, 0));
      return;
    }
    String frameKey = normalVideoFrameKey(item);
    if (holder != null && applyCachedFrame(holder, item)) return;
    if (holder == null && frameCache.get(frameKey) != null) return;
    if (item.coverUrl.length() > 0) {
      loadCover(index, item);
      return;
    }
    requestFrame(frameKey, () -> extractFirstFrame(item.streamUrl),
      bitmap -> applyLoadedVideoFrame(index, frameKey, bitmap));
  }

  private boolean applyCachedFrame(ShortVideoHolder holder, ShortVideoItem item) {
    if (!isBoundVideoFrame(holder, item)) return false;
    Bitmap cached = frameCache.get(normalVideoFrameKey(item));
    if (cached == null) return false;
    applyVideoFrame(holder, item, cached);
    return true;
  }

  private void applyVideoFrame(ShortVideoHolder holder, ShortVideoItem item, Bitmap bitmap) {
    if (bitmap == null || !isBoundVideoFrame(holder, item)) return;
    holder.cover.setImageBitmap(bitmap);
    holder.cover.setScaleType(videoFitMode ? ImageView.ScaleType.FIT_CENTER : ImageView.ScaleType.CENTER_CROP);
  }

  private void loadCover(int index, ShortVideoItem item) {
    if (destroying) return;
    String frameKey = normalVideoFrameKey(item);
    requestFrame(frameKey, () -> loadBitmap(item.coverUrl, PLAYER_COVER_MAX_WIDTH, PLAYER_COVER_MAX_HEIGHT),
      bitmap -> applyLoadedVideoFrame(index, frameKey, bitmap));
  }

  private String normalVideoFrameKey(ShortVideoItem item) {
    if (item == null) return "";
    if (item.isGallery()) return item.id;
    String source = item.coverUrl.length() > 0 ? "cover:" + item.coverUrl : "stream:" + item.streamUrl;
    return "video-frame:" + item.id.length() + ":" + item.id + ":" + source;
  }

  private static final class FrameLoadingWindow {
    final Set<String> wanted;
    final String current;
    FrameLoadingWindow(Set<String> wanted, String current) { this.wanted = wanted; this.current = current; }
  }

  private void refreshFrameLoadingWindow() {
    Set<String> wanted = new HashSet<>();
    String current = "";
    if (activityResumed && !destroying && !isFinishing() && authorOverlay == null && !commentsOpen() && !feedSearchOpen()
      && currentIndex >= 0 && currentIndex < videos.size()) {
      for (int index = Math.max(0, currentIndex - 1); index <= Math.min(videos.size() - 1, currentIndex + 1); index++) {
        ShortVideoItem item = videos.get(index);
        if (!item.isGallery()) {
          String key = normalVideoFrameKey(item);
          wanted.add(key);
          if (index == currentIndex) current = key;
        } else {
          ShortVideoHolder holder = attachedHolders.get(index);
          int selected = holder == null ? galleryPositions.getOrDefault(item.id, 0) : holder.galleryIndex;
          selected = Math.max(0, Math.min(selected, item.galleryItems.size() - 1));
          for (int mediaIndex = Math.max(0, selected - 1); mediaIndex <= Math.min(item.galleryItems.size() - 1, selected + 1); mediaIndex++) {
            String key = galleryCacheKey(item, mediaIndex);
            wanted.add(key);
            if (index == currentIndex && mediaIndex == selected) current = key;
          }
        }
      }
    }
    frameLoadingWindow = new FrameLoadingWindow(Collections.unmodifiableSet(wanted), current);
    frameLoading.prune();
  }

  private void pauseFrameLoading() {
    standby.clear();
    dragDestination = -1;
    frameLoadingWindow = new FrameLoadingWindow(Collections.emptySet(), "");
    frameLoading.prune();
  }

  private void resumeFrameLoading() {
    refreshFrameLoadingWindow();
    if (frameLoadingWindow.current.length() == 0) return;
    ShortVideoItem item = videos.get(currentIndex);
    if (!item.isGallery()) { bindFrame(currentIndex); return; }
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    if (holder == null) return;
    GalleryMedia media = galleryMediaAt(item, holder.galleryIndex);
    if (media != null && media.isVideo()) loadGalleryFrame(holder, item, holder.galleryIndex, 0);
    else loadGalleryImage(holder, item, holder.galleryIndex, 0);
  }

  private void requestFrame(String key, Callable<Bitmap> read, Consumer<Bitmap> paint) {
    requestFrame(key, read, paint, null);
  }

  private void requestFrame(String key, Callable<Bitmap> read, Consumer<Bitmap> paint, Runnable failed) {
    refreshFrameLoadingWindow();
    frameLoading.offer(key, () -> frameLoadingWindow.wanted.contains(key), () -> frameLoadingWindow.current.equals(key),
      () -> { Bitmap cached = frameCache.get(key); return cached == null ? read.call() : cached; }, paint != null,
      bitmap -> {
        if (destroying) return;
        frameCache.put(key, bitmap);
        if (destroying) { frameCache.remove(key); return; }
        if (paint != null) mainHandler.post(() -> {
          if (!destroying && frameLoadingWindow.wanted.contains(key)) paint.accept(bitmap);
        });
      }, failed == null ? null : () -> {
        if (!destroying) mainHandler.post(() -> {
          if (!destroying) failed.run();
        });
      });
  }

  private boolean isBoundVideoFrame(ShortVideoHolder holder, ShortVideoItem item) {
    return !destroying && holder != null && item != null && holder.index >= 0 && holder.index < videos.size()
      && attachedHolders.get(holder.index) == holder && videos.get(holder.index) == item;
  }

  private void applyLoadedVideoFrame(int index, String frameKey, Bitmap bitmap) {
    if (destroying || index < 0 || index >= videos.size()) return;
    ShortVideoItem current = videos.get(index);
    if (!frameKey.equals(normalVideoFrameKey(current))) return;
    applyVideoFrame(attachedHolders.get(index), current, bitmap);
  }

  private Bitmap extractFirstFrame(String url) {
    MediaMetadataRetriever retriever = new MediaMetadataRetriever();
    try {
      retriever.setDataSource(url, new HashMap<>());
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
        return retriever.getScaledFrameAtTime(
          0,
          MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
          PLAYER_COVER_MAX_WIDTH,
          PLAYER_COVER_MAX_HEIGHT
        );
      }
      return scaleBitmapToFit(
        retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC),
        PLAYER_COVER_MAX_WIDTH,
        PLAYER_COVER_MAX_HEIGHT
      );
    } catch (Exception ignored) {
      return null;
    } finally {
      try {
        retriever.release();
      } catch (Exception ignored) {}
    }
  }

  private Bitmap loadBitmap(String url, int maxWidth, int maxHeight) {
    HttpURLConnection connection = null;
    try {
      connection = (HttpURLConnection) new URL(url).openConnection();
      connection.setConnectTimeout(5000);
      connection.setReadTimeout(8000);
      connection.setRequestProperty("Accept", "image/*");
      connection.connect();
      byte[] bytes = NativeShortVideoImageLoader.read(connection);
      BitmapFactory.Options bounds = new BitmapFactory.Options();
      bounds.inJustDecodeBounds = true;
      BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
      BitmapFactory.Options options = new BitmapFactory.Options();
      options.inSampleSize = bitmapSampleSize(bounds.outWidth, bounds.outHeight, maxWidth, maxHeight);
      return scaleBitmapToFit(
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options),
        maxWidth,
        maxHeight
      );
    } catch (Exception ignored) {
      return null;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  private int bitmapSampleSize(int width, int height, int maxWidth, int maxHeight) {
    if (width <= 0 || height <= 0 || maxWidth <= 0 || maxHeight <= 0) return 1;
    int sample = 1;
    // The image is fitted inside this box after decoding. Either oversized axis
    // can determine that fit, including long portraits and panoramic images.
    // Keep the largest power-of-two sample that does not undershoot that fit.
    while (width / (sample * 2L) >= maxWidth || height / (sample * 2L) >= maxHeight) sample *= 2;
    return sample;
  }

  @Nullable
  private Bitmap scaleBitmapToFit(@Nullable Bitmap bitmap, int maxWidth, int maxHeight) {
    if (bitmap == null || bitmap.getWidth() <= 0 || bitmap.getHeight() <= 0) return bitmap;
    float scale = Math.min(1f, Math.min(maxWidth / (float) bitmap.getWidth(), maxHeight / (float) bitmap.getHeight()));
    if (scale >= 1f) return bitmap;
    int width = Math.max(1, Math.round(bitmap.getWidth() * scale));
    int height = Math.max(1, Math.round(bitmap.getHeight() * scale));
    Bitmap scaled = Bitmap.createScaledBitmap(bitmap, width, height, true);
    if (scaled != bitmap) bitmap.recycle();
    return scaled;
  }

  private void readVideos() {
    String baseUrl = getIntent().getStringExtra(EXTRA_BASE_URL);
    String json = getIntent().getStringExtra(EXTRA_VIDEOS_JSON);
    if (json == null) return;
    try {
      videos.addAll(ShortVideoFeedContract.decode(json, baseUrl));
    } catch (Exception error) {
      Log.e(TAG, "Unable to decode initial short-video feed", error);
    }
  }

  private void showStatus(String text) {
    statusGeneration++;
    if (statusView == null) return;
    statusView.setOnClickListener(null);
    statusView.setClickable(false);
    statusView.setText(text);
    statusView.setVisibility(View.VISIBLE);
  }

  private void hideStatus() {
    statusGeneration++;
    if (statusView == null) return;
    statusView.setOnClickListener(null);
    statusView.setClickable(false);
    statusView.setVisibility(View.GONE);
  }

  private void showTransientStatus(String text) {
    showStatus(text);
    long generation = statusGeneration;
    mainHandler.postDelayed(() -> {
      if (generation == statusGeneration && !restoreGalleryPlaybackStatus()) hideStatus();
    }, 1400);
  }

  private void showFeedReadRetry(String text, Runnable retry) {
    String suffix = "请重试";
    String message = text.endsWith(suffix) ? text.substring(0, text.length() - suffix.length()) : text + "，";
    showStatus(message + "点此重试");
    if (statusView == null) return;
    long generation = statusGeneration;
    statusView.setOnClickListener(view -> {
      if (generation != statusGeneration || destroying || isFinishing()) return;
      hideStatus();
      retry.run();
    });
  }

  private void showPersistentDeleteStatus(String text, String actionLabel, @Nullable Runnable action) {
    if (deleteStatusView != null) deleteStatusView.show(text, actionLabel, action);
  }

  private void clearPersistentDeleteStatus() {
    if (deleteStatusView != null) deleteStatusView.hide();
  }

  private void readControlPreferences() {
    SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
    muted = prefs.getBoolean(PREF_MUTED, false);
    videoFitMode = prefs.getBoolean(PREF_VIDEO_FIT_MODE, true);
    autoNext = prefs.getBoolean(PREF_AUTO_NEXT, false);
    followedAuthorKeys.clear();
    followedAuthorKeys.addAll(new HashSet<>(prefs.getStringSet(PREF_FOLLOWED_AUTHOR_KEYS, Collections.emptySet())));
  }

  private void writeControlPreference(String key, boolean value) {
    getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().putBoolean(key, value).apply();
  }

  private void persistVideoInteractionKeys(String key, Set<String> values) {
    getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
      .edit()
      .putStringSet(key, new HashSet<>(values))
      .apply();
  }

  private float activeVolume() {
    return muted ? 0f : 1f;
  }

  private int activeRepeatMode() {
    return autoNext ? Player.REPEAT_MODE_OFF : Player.REPEAT_MODE_ONE;
  }

  private void toggleMuted() {
    muted = !muted;
    writeControlPreference(PREF_MUTED, muted);
    applyPlaybackControlState();
    refreshVisibleRails();
    showTransientStatus(muted ? "已静音" : "已开声");
  }

  private void toggleVideoFitMode() {
    videoFitMode = !videoFitMode;
    writeControlPreference(PREF_VIDEO_FIT_MODE, videoFitMode);
    applyVideoFitModeToPlayers();
    showTransientStatus(videoFitMode ? "画面已切换为自适应，完整显示视频" : "画面已切换为裁切，铺满屏幕");
  }

  private void toggleAutoNext() {
    autoNext = !autoNext;
    if (!autoNext) cancelGalleryContinuation();
    writeControlPreference(PREF_AUTO_NEXT, autoNext);
    feedPaging.clearPendingAutoAdvance();
    applyPlaybackControlState();
    refreshVisibleRails();
    resumeGalleryAutoAdvanceIfNeeded();
    showTransientStatus(autoNext ? "已开启连播" : "已关闭连播");
  }

  private void applyPlaybackControlState() {
    int repeatMode = activeRepeatMode();
    for (Map.Entry<Integer, ExoPlayer> entry : playerCache.entrySet()) {
      ExoPlayer player = entry.getValue();
      player.setRepeatMode(repeatMode);
      player.setVolume(player == activePlayer ? activeVolume() : 0f);
    }
    if (gallerySegmentPlayer != null) {
      ShortVideoItem galleryItem = gallerySegmentFeedIndex >= 0 && gallerySegmentFeedIndex < videos.size() ? videos.get(gallerySegmentFeedIndex) : null;
      gallerySegmentPlayer.setRepeatMode(galleryItem != null && galleryItem.isSingleLivePhoto() && !autoNext ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
      gallerySegmentPlayer.setVolume(0f);
    }
    if (gallerySoundPlayer != null) {
      gallerySoundPlayer.setRepeatMode(Player.REPEAT_MODE_ONE);
      gallerySoundPlayer.setVolume(activeVolume());
    }
  }

  private void refreshVisibleRails() {
    for (ShortVideoHolder holder : attachedHolders.values()) {
      if (holder.index < 0 || holder.index >= videos.size()) continue;
      bindRail(holder, videos.get(holder.index));
    }
  }

  private void loadFeedAsync(String feedUrl, int startIndex) {
    pauseFrameLoading();
    cancelVideoPrefetch();
    String normalizedFeedUrl = normalizeFeedUrl(feedUrl);
    long replacementGeneration = feedPaging.beginFeedReplacement(normalizedFeedUrl);
    loadingMoreVideos = true;
    long actionRevision = actionSnapshots.revision();
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(normalizedFeedUrl, token);
      mainHandler.post(() -> {
        if (!token.isCurrent()) return;
        if (!feedPaging.finishFeedReplacement(replacementGeneration, normalizedFeedUrl)) return;
        loadingMoreVideos = feedPaging.isLoading();
        if (!result.succeeded()) {
          feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
          showFeedReadRetry(result.publicMessage(), () -> {
            if (token.isCurrent()) loadFeedAsync(normalizedFeedUrl, startIndex);
          });
          return;
        }
        FeedPage page = result.value;
        acceptServerActionSnapshots(page.items, actionRevision);
        videos.clear();
        videos.addAll(page.items);
        actionSnapshots.applyAll(videos);
        actionPreferences.reconcile(videos);
        syncPendingVideoActions(false);
        nextFeedOffset = page.nextOffset();
        nextFeedCursor = page.nextCursor;
        hasMoreVideos = page.hasMore;
        feedPaging.replaceFeed(normalizedFeedUrl, nextFeedCursor, hasMoreVideos);
        currentScreen = captureFeedScreen();
        adapter.notifyDataSetChanged();
        if (videos.isEmpty()) {
          showStatus("暂无短视频");
        } else {
          int safeIndex = Math.max(0, Math.min(startIndex, videos.size() - 1));
          if (openAuthorPanelOnStart) openInitialAuthorScreen(safeIndex);
          else startPlaybackAt(safeIndex);
        }
      });
    });
  }

  private String normalizeFeedUrl(String feedUrl) {
    String raw = feedUrl == null ? "" : feedUrl;
    Uri uri = Uri.parse(raw);
    if (!uri.isHierarchical() || uri.getQueryParameter("limit") != null) return raw;
    return uri.buildUpon().appendQueryParameter("limit", String.valueOf(FEED_PAGE_LIMIT)).build().toString();
  }

  private String pagedFeedUrl(String feedUrl, int offset, String cursor, int limit) {
    Uri.Builder builder = feedUrlWithoutParameters(feedUrl, "offset", "cursor", "limit");
    String normalizedCursor = cursor == null ? "" : cursor.trim();
    if (normalizedCursor.length() > 0) builder.appendQueryParameter("cursor", normalizedCursor);
    else builder.appendQueryParameter("offset", String.valueOf(Math.max(0, offset)));
    builder.appendQueryParameter("limit", String.valueOf(Math.max(1, limit)));
    return builder.build().toString();
  }

  private Uri.Builder feedUrlWithoutParameters(String raw, String... excluded) {
    Uri uri = Uri.parse(raw == null ? "" : raw);
    Uri.Builder builder = uri.buildUpon().clearQuery();
    String query = uri.getEncodedQuery();
    if (query == null || query.isEmpty()) return builder;
    List<String> excludedNames = Arrays.asList(excluded);
    StringBuilder kept = new StringBuilder();
    // Keep the original value encoding, including form-encoded spaces.
    for (String field : query.split("&")) {
      if (field.isEmpty()) continue;
      int separator = field.indexOf('=');
      String name = Uri.decode(separator < 0 ? field : field.substring(0, separator));
      if (excludedNames.contains(name)) continue;
      if (kept.length() > 0) kept.append('&');
      kept.append(field);
    }
    if (kept.length() > 0) builder.encodedQuery(kept.toString());
    return builder;
  }

  private NativeShortVideoFeedPaging.ReadResult<FeedPage> readFeedPage(String feedUrl) {
    return feedReader.read(feedUrl);
  }

  private NativeShortVideoFeedPaging.ReadResult<FeedPage> readFeedPage(String feedUrl, NativeShortVideoFeedTransport.Cancellation cancellation) {
    return feedReader.read(feedUrl, cancellation);
  }

  private void showAuthorPanel(ShortVideoItem seed) {
    if (seed == null) return;
    if (seed.author.length() == 0 && seed.authorSecUid.length() == 0) {
      showStatus("这个视频没有作者信息");
      mainHandler.postDelayed(this::hideStatus, 1600);
      return;
    }
    pushCurrentScreen();
    renderAuthorScreen(new AuthorScreenState(seed, null, "works", currentFeedSort()));
  }

  private void renderAuthorScreen(AuthorScreenState screen) {
    cancelStageGestures();
    pauseFrameLoading();
    cancelVideoPrefetch();
    feedRequests.cancel();
    applyCanonicalActionSnapshots(screen);
    if (screen.page != null) actionPreferences.reconcile(screen.page.items);
    ShortVideoItem seed = screen.seed;
    removeAuthorOverlay();
    screen.loadingMore = false;
    cancelGalleryAutoAdvance();
    if (activePlayer != null) {
      activePlayer.pause();
      stopProgressUpdates();
    }
    if (gallerySoundPlayer != null) gallerySoundPlayer.pause();
    currentScreen = screen;

    refreshScreenAwake();

    FrameLayout overlay = new FrameLayout(this) {
      private float authorTouchStartX;
      private float authorTouchStartY;
      private boolean authorHorizontalGesture;
      private boolean authorTouchActive;

      @Override
      public boolean onInterceptTouchEvent(MotionEvent event) {
        if (event == null) return super.onInterceptTouchEvent(event);
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
          authorTouchStartX = event.getX();
          authorTouchStartY = event.getY();
          authorTouchActive = true;
          authorHorizontalGesture = false;
          return super.onInterceptTouchEvent(event);
        }
        if (!authorTouchActive) return super.onInterceptTouchEvent(event);
        if (action == MotionEvent.ACTION_MOVE) {
          float dx = event.getX() - authorTouchStartX;
          float dy = event.getY() - authorTouchStartY;
          if (Math.abs(dx) > dp(22) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO) {
            authorHorizontalGesture = true;
            return true;
          }
        }
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
          authorTouchActive = false;
          authorHorizontalGesture = false;
        }
        return super.onInterceptTouchEvent(event);
      }

      @Override
      public boolean onTouchEvent(MotionEvent event) {
        if (event == null) return true;
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
          authorTouchStartX = event.getX();
          authorTouchStartY = event.getY();
          authorTouchActive = true;
          authorHorizontalGesture = false;
          return true;
        }
        if (!authorTouchActive) return true;
        if (action == MotionEvent.ACTION_UP) {
          float dx = event.getX() - authorTouchStartX;
          float dy = event.getY() - authorTouchStartY;
          boolean horizontal = authorHorizontalGesture || (Math.abs(dx) > dp(72) && Math.abs(dx) > Math.abs(dy) * HORIZONTAL_GESTURE_RATIO);
          authorTouchActive = false;
          authorHorizontalGesture = false;
          if (horizontal) {
            if (dx > 0) navigateBack();
            return true;
          }
        }
        if (action == MotionEvent.ACTION_CANCEL) {
          authorTouchActive = false;
          authorHorizontalGesture = false;
          return true;
        }
        return true;
      }
    };
    overlay.setBackgroundColor(0xFFF7F8FA);
    overlay.setClickable(true);

    LinearLayout sheet = new LinearLayout(this);
    sheet.setOrientation(LinearLayout.VERTICAL);
    sheet.setPadding(0, 0, 0, dp(10));
    sheet.setBackgroundColor(0xFFF7F8FA);
    sheet.setClickable(true);
    FrameLayout.LayoutParams sheetParams = new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    );
    overlay.addView(sheet, sheetParams);

    LinearLayout top = new LinearLayout(this);
    top.setOrientation(LinearLayout.HORIZONTAL);
    top.setGravity(Gravity.CENTER_VERTICAL);
    top.setPadding(dp(10), dp(4), dp(10), 0);
    TextView close = iconText("‹", 34, Color.TRANSPARENT);
    close.setTextColor(0xFF161823);
    close.setContentDescription("返回");
    close.setOnClickListener(view -> navigateBack());
    top.addView(close, new LinearLayout.LayoutParams(dp(42), dp(42)));
    TextView title = new TextView(this);
    title.setText("主页");
    title.setTextColor(0xFF161823);
    title.setTextSize(15);
    title.setTypeface(Typeface.DEFAULT_BOLD);
    title.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
    top.addView(title, titleParams);
    top.addView(new View(this), new LinearLayout.LayoutParams(dp(42), dp(42)));
    sheet.addView(top, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));

    LinearLayout profileSection = new LinearLayout(this);
    profileSection.setOrientation(LinearLayout.VERTICAL);
    profileSection.setBackgroundColor(0xFFF7F8FA);
    sheet.addView(profileSection, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));

    FrameLayout hero = new FrameLayout(this);
    hero.setBackgroundColor(0xFFF7F8FA);

    LinearLayout heroIdentity = new LinearLayout(this);
    heroIdentity.setOrientation(LinearLayout.HORIZONTAL);
    heroIdentity.setGravity(Gravity.CENTER_VERTICAL);
    heroIdentity.setPadding(dp(16), dp(8), dp(16), dp(8));
    FrameLayout heroAvatarShell = new FrameLayout(this);
    heroAvatarShell.setBackground(circleDrawable(Color.WHITE));
    heroAvatarShell.addView(authorAvatarView(seed, dp(74)), new FrameLayout.LayoutParams(dp(74), dp(74), Gravity.CENTER));
    heroIdentity.addView(heroAvatarShell, new LinearLayout.LayoutParams(dp(80), dp(80)));
    LinearLayout heroInfo = new LinearLayout(this);
    heroInfo.setOrientation(LinearLayout.VERTICAL);
    heroInfo.setGravity(Gravity.CENTER_VERTICAL);
    heroInfo.setPadding(dp(12), 0, 0, 0);
    TextView heroName = new TextView(this);
    heroName.setText(displayAuthor(seed));
    heroName.setTextColor(0xFF161823);
    heroName.setTextSize(21);
    heroName.setTypeface(Typeface.DEFAULT_BOLD);
    heroName.setSingleLine(true);
    heroName.setEllipsize(TextUtils.TruncateAt.END);
    TextView heroHandle = new TextView(this);
    heroHandle.setText(authorHandleText(seed));
    heroHandle.setTextColor(0xFF8A8F99);
    heroHandle.setTextSize(12);
    heroHandle.setPadding(0, dp(5), 0, 0);
    heroHandle.setSingleLine(true);
    heroHandle.setEllipsize(TextUtils.TruncateAt.END);
    heroInfo.addView(heroName);
    heroInfo.addView(heroHandle);
    heroIdentity.addView(heroInfo, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
    hero.addView(heroIdentity, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));
    profileSection.addView(hero, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(112)
    ));

    LinearLayout head = new LinearLayout(this);
    head.setOrientation(LinearLayout.VERTICAL);
    head.setPadding(dp(14), dp(4), dp(14), dp(5));

    if (seed.authorSignature.length() > 0) {
      TextView signature = new TextView(this);
      signature.setText(seed.authorSignature);
      signature.setTextColor(0xFF343840);
      signature.setTextSize(13);
      signature.setPadding(0, 0, 0, 0);
      signature.setMaxLines(3);
      head.addView(signature);
    }
    String metaText = authorMetaLineText(seed);
    if (metaText.length() > 0) {
      TextView meta = new TextView(this);
      meta.setText(metaText);
      meta.setTextColor(0xFF60646E);
      meta.setTextSize(11);
      meta.setGravity(Gravity.CENTER_VERTICAL);
      meta.setPadding(dp(7), dp(3), dp(7), dp(3));
      meta.setMaxLines(1);
      meta.setBackground(roundedDrawable(0xFFEFF1F5, dp(4)));
      LinearLayout.LayoutParams metaParams = new LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      );
      metaParams.topMargin = dp(6);
      head.addView(meta, metaParams);
    }
    profileSection.addView(head);

    final LinearLayout profileStats = authorProfileStatsRow(seed);
    if (profileStats != null) {
      profileStats.setPadding(dp(14), dp(4), dp(14), dp(4));
      LinearLayout.LayoutParams profileStatsParams = new LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      );
      profileStatsParams.bottomMargin = dp(6);
      profileSection.addView(profileStats, profileStatsParams);
    }

    final boolean shouldLoadInitialAuthorPage = screen.page == null || screen.page.items.isEmpty();
    final FeedPage[] pageRef = new FeedPage[] { shouldLoadInitialAuthorPage ? sortedLocalAuthorPage(seed, screen.sort) : screen.page.copy() };
    final String[] activeTab = new String[] { screen.activeTab == null ? "works" : screen.activeTab };
    final Runnable[] render = new Runnable[1];
    final boolean[] profileCollapsed = new boolean[] { screen.worksScrollY >= dp(192) };
    final int[] profileExpandedHeight = new int[] { 0 };
    final ValueAnimator[] profileAnimator = new ValueAnimator[1];
    final int[] profileTransitionGestureId = new int[] { -1 };
    final long[] profileTransitionBlockedUntil = new long[] { 0L };
    final Runnable[] updateAuthorChrome = new Runnable[1];

    LinearLayout actions = new LinearLayout(this);
    actions.setOrientation(LinearLayout.HORIZONTAL);
    actions.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams actionsParams = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(42)
    );
    actionsParams.leftMargin = dp(14);
    actionsParams.rightMargin = dp(14);
    actionsParams.bottomMargin = dp(6);
    profileSection.addView(actions, actionsParams);

    TextView follow = authorActionButton("", true, authorInteractionKey(seed).length() > 0, null);
    follow.setOnClickListener(view -> {
      toggleFollowingAuthor(seed, () -> bindFollowButton(follow, seed));
    });
    bindFollowButton(follow, seed);
    LinearLayout.LayoutParams followParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1.35f);
    followParams.rightMargin = dp(6);
    actions.addView(follow, followParams);

    TextView filter = authorActionButton("只看TA", false, seed.authorSecUid.length() > 0, view -> switchToAuthorFeed(screen));
    LinearLayout.LayoutParams filterParams = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, .85f);
    filterParams.rightMargin = dp(6);
    actions.addView(filter, filterParams);

    String authorProfileUrl = authorOriginalUrl(seed);
    TextView douyin = authorActionButton("抖音主页", false, authorProfileUrl.length() > 0, view -> openAuthorOriginal(seed));
    actions.addView(douyin, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, .85f));

    LinearLayout tabBar = new LinearLayout(this);
    tabBar.setOrientation(LinearLayout.HORIZONTAL);
    tabBar.setGravity(Gravity.CENTER_VERTICAL);
    tabBar.setPadding(dp(14), 0, dp(14), 0);
    LinearLayout tabs = new LinearLayout(this);
    tabs.setOrientation(LinearLayout.HORIZONTAL);
    tabs.setGravity(Gravity.CENTER);
    tabBar.addView(tabs, new LinearLayout.LayoutParams(0, dp(38), 1f));

    TextView sortButton = authorActionButton("\u21c5 " + authorSortLabel(screen.sort), false, true, view -> showAuthorSortDialog(screen, pageRef, activeTab, render));
    sortButton.setTextSize(12);
    LinearLayout.LayoutParams sortParams = new LinearLayout.LayoutParams(dp(100), dp(30));
    sortParams.gravity = Gravity.CENTER_VERTICAL;
    tabBar.addView(sortButton, sortParams);
    sheet.addView(tabBar, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(40)
    ));

    updateAuthorChrome[0] = () -> {
      if (profileAnimator[0] != null && profileAnimator[0].isRunning()) return;
      long now = System.currentTimeMillis();
      if (now < profileTransitionBlockedUntil[0]) {
        profileTransitionGestureId[0] = screen.worksGestureId;
        return;
      }
      boolean worksTab = "works".equals(activeTab[0]);
      boolean freshGesture = screen.worksGestureId > 0
        && screen.worksGestureId != profileTransitionGestureId[0];
      boolean shouldCollapse = worksTab
        && !profileCollapsed[0]
        && freshGesture
        && screen.worksGestureDirection < 0
        && screen.worksScrollY >= dp(160);
      boolean shouldExpand = profileCollapsed[0]
        && (!worksTab || (freshGesture && screen.worksGestureDirection > 0 && screen.worksScrollY <= dp(8)));
      if (!shouldCollapse && !shouldExpand) return;
      profileCollapsed[0] = shouldCollapse;
      if (worksTab) profileTransitionGestureId[0] = screen.worksGestureId;
      profileTransitionBlockedUntil[0] = now + 520L;
      title.setText(profileCollapsed[0] ? displayAuthor(seed) : "主页");
      if (shouldExpand && worksTab) resetAuthorWorksScrollToTop(screen);
      animateAuthorProfileSection(profileSection, profileCollapsed[0], profileExpandedHeight, profileAnimator);
      if (shouldExpand && worksTab) {
        profileSection.postDelayed(() -> {
          if (!profileCollapsed[0]) resetAuthorWorksScrollToTop(screen);
        }, 240L);
        profileSection.postDelayed(() -> {
          if (!profileCollapsed[0]) resetAuthorWorksScrollToTop(screen);
        }, 420L);
      }
    };

    profileSection.post(() -> {
      if (profileSection.getHeight() > 0) profileExpandedHeight[0] = profileSection.getHeight();
      if (!profileCollapsed[0]) return;
      ViewGroup.LayoutParams params = profileSection.getLayoutParams();
      params.height = 0;
      profileSection.setLayoutParams(params);
      profileSection.setAlpha(0f);
      profileSection.setTranslationY(-dp(12));
      profileSection.setVisibility(View.INVISIBLE);
      title.setText(displayAuthor(seed));
    });

    FrameLayout content = new FrameLayout(this);
    sheet.addView(content, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      0,
      1f
    ));

    render[0] = () -> {
      screen.page = pageRef[0].copy();
      screen.activeTab = activeTab[0];
      currentScreen = screen;
      sortButton.setText("\u21c5 " + authorSortLabel(screen.sort));
      int worksTotal = Math.max(pageRef[0].total, pageRef[0].items.size());
      renderAuthorTabs(tabs, activeTab[0], worksTotal, nextTab -> {
        activeTab[0] = nextTab;
        screen.activeTab = nextTab;
        render[0].run();
      });
      content.removeAllViews();
      content.addView(authorTabContent(screen, pageRef[0], activeTab[0], () -> loadMoreAuthorPage(screen, pageRef, render), updateAuthorChrome[0]), new FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      ));
      updateAuthorChrome[0].run();
    };
    render[0].run();

    rootView.addView(overlay, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));
    authorOverlay = overlay;

    if (shouldLoadInitialAuthorPage) loadInitialAuthorPage(screen, pageRef, render);
  }

  private void removeAuthorOverlay() {
    if (authorOverlay != null) {
      feedRequests.cancel();
      if (currentScreen instanceof AuthorScreenState) ((AuthorScreenState) currentScreen).loadingMore = false;
      rootView.removeView(authorOverlay);
      authorOverlay = null;
    }
    hideSystemBars();
  }

  private boolean ownsAuthorScreen(AuthorScreenState screen, View overlay) {
    return !destroying && !isFinishing() && overlay != null && authorOverlay == overlay && currentScreen == screen;
  }

  private void loadInitialAuthorPage(AuthorScreenState screen, FeedPage[] pageRef, Runnable[] render) {
    View overlay = authorOverlay;
    if (!ownsAuthorScreen(screen, overlay)) return;
    String url = authorFeedUrl(screen.seed, 0, AUTHOR_PAGE_LIMIT, screen.sort);
    if (url.length() == 0) return;
    screen.loadingMore = true;
    long actionRevision = actionSnapshots.revision();
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(url, token);
      mainHandler.post(() -> {
        if (!token.isCurrent() || !ownsAuthorScreen(screen, overlay)) return;
        screen.loadingMore = false;
        if (!result.succeeded()) {
          showTransientStatus(result.publicMessage());
          if (render[0] != null) render[0].run();
          return;
        }
        FeedPage loaded = result.value;
        if (!loaded.items.isEmpty()) {
          acceptServerActionSnapshots(loaded.items, actionRevision);
          actionPreferences.reconcile(loaded.items);
          pageRef[0] = loaded;
          screen.page = loaded.copy();
        }
        if (render[0] != null) render[0].run();
      });
    });
  }

  private void animateAuthorProfileSection(
    LinearLayout section,
    boolean collapsed,
    int[] expandedHeightRef,
    ValueAnimator[] animatorRef
  ) {
    if (section == null || expandedHeightRef == null || animatorRef == null) return;
    if (animatorRef[0] != null) animatorRef[0].cancel();

    int currentHeight = Math.max(0, section.getHeight());
    if (!collapsed && currentHeight == 0 && expandedHeightRef[0] <= 0) {
      ViewGroup.LayoutParams measureParams = section.getLayoutParams();
      measureParams.height = ViewGroup.LayoutParams.WRAP_CONTENT;
      section.setLayoutParams(measureParams);
      section.setVisibility(View.VISIBLE);
      section.post(() -> {
        if (section.getHeight() > 0) expandedHeightRef[0] = section.getHeight();
        animateAuthorProfileSection(section, false, expandedHeightRef, animatorRef);
      });
      return;
    }

    if (collapsed && currentHeight > 0) {
      expandedHeightRef[0] = Math.max(expandedHeightRef[0], currentHeight);
    }
    int targetHeight = collapsed ? 0 : Math.max(1, expandedHeightRef[0]);
    if (currentHeight == targetHeight) {
      section.setVisibility(collapsed ? View.INVISIBLE : View.VISIBLE);
      section.setAlpha(collapsed ? 0f : 1f);
      section.setTranslationY(collapsed ? -dp(12) : 0f);
      return;
    }

    section.setVisibility(View.VISIBLE);
    ValueAnimator animator = ValueAnimator.ofInt(currentHeight, targetHeight);
    animatorRef[0] = animator;
    animator.setDuration(190);
    animator.setInterpolator(GALLERY_SETTLE_INTERPOLATOR);
    animator.addUpdateListener(valueAnimator -> {
      int height = (Integer) valueAnimator.getAnimatedValue();
      ViewGroup.LayoutParams params = section.getLayoutParams();
      params.height = height;
      section.setLayoutParams(params);
      float progress = expandedHeightRef[0] <= 0 ? (collapsed ? 0f : 1f) : Math.min(1f, height / (float) expandedHeightRef[0]);
      section.setAlpha(progress);
      section.setTranslationY(-dp(12) * (1f - progress));
    });
    animator.addListener(new AnimatorListenerAdapter() {
      @Override
      public void onAnimationEnd(Animator animation) {
        if (animatorRef[0] != animator) return;
        ViewGroup.LayoutParams params = section.getLayoutParams();
        params.height = collapsed ? 0 : ViewGroup.LayoutParams.WRAP_CONTENT;
        section.setLayoutParams(params);
        section.setVisibility(collapsed ? View.INVISIBLE : View.VISIBLE);
        section.setAlpha(collapsed ? 0f : 1f);
        section.setTranslationY(collapsed ? -dp(12) : 0f);
        Log.i(TAG, "author profile " + (collapsed ? "collapsed" : "expanded"));
        animatorRef[0] = null;
      }
    });
    animator.start();
  }

  private void resetAuthorWorksScrollToTop(AuthorScreenState screen) {
    if (screen == null || screen.worksScrollView == null) return;
    ScrollView scroll = screen.worksScrollView;
    screen.worksScrollY = 0;
    scroll.fling(0);
    scroll.requestFocus(View.FOCUS_UP);
    scroll.fullScroll(View.FOCUS_UP);
    scroll.scrollTo(0, 0);
    scroll.postOnAnimation(() -> {
      if (screen.worksScrollView != scroll) return;
      screen.worksScrollY = 0;
      scroll.fullScroll(View.FOCUS_UP);
      scroll.scrollTo(0, 0);
    });
  }

  private TextView authorActionButton(String label, boolean primary, boolean enabled, View.OnClickListener listener) {
    TextView view = new TextView(this);
    view.setText(label);
    view.setTextColor(primary ? Color.WHITE : 0xFF161823);
    view.setTextSize(14);
    view.setTypeface(Typeface.DEFAULT_BOLD);
    view.setGravity(Gravity.CENTER);
    view.setEnabled(enabled);
    view.setAlpha(enabled ? 1f : 0.52f);
    view.setBackground(roundedDrawable(primary ? 0xFFFE2C55 : 0xFFEFF1F5, dp(8)));
    view.setOnClickListener(listener);
    return view;
  }

  private String authorOriginalUrl(ShortVideoItem item) {
    if (item == null) return "";
    String profileUrl = item.authorProfileUrl.trim();
    if (profileUrl.startsWith("http://") || profileUrl.startsWith("https://")) return profileUrl;
    return item.authorSecUid.length() > 0 ? "https://www.douyin.com/user/" + Uri.encode(item.authorSecUid) : "";
  }

  private void openAuthorOriginal(ShortVideoItem item) {
    String url = authorOriginalUrl(item);
    if (url.length() == 0) {
      showTransientStatus("没有作者主页");
      return;
    }
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
    } catch (Exception error) {
      showTransientStatus("无法打开作者主页");
    }
  }

  private void showAuthorSortDialog(AuthorScreenState screen, FeedPage[] pageRef, String[] activeTab, Runnable[] render) {
    String[] labels = new String[] { "时间倒序", "时间正序", "最近点赞", "点赞最多", "点赞最少", "评论最多", "时长最长", "文件大小" };
    String[] values = new String[] { "published", "publishedAsc", "liked", "likes", "likesAsc", "comments", "duration", "size" };
    int checked = 0;
    for (int i = 0; i < values.length; i++) {
      if (values[i].equals(screen.sort)) {
        checked = i;
        break;
      }
    }
    AlertDialog dialog = new AlertDialog.Builder(this)
      .setTitle("作者作品排序")
      .setSingleChoiceItems(labels, checked, (choice, which) -> {
        choice.dismiss();
        if (which < 0 || which >= values.length || (values[which].equals(screen.sort) && !screen.loadingMore)) return;
        applyAuthorSort(screen, pageRef, activeTab, render, values[which]);
      })
      .setNegativeButton("取消", null)
      .create();
    dialog.setOnDismissListener(ignored -> hideSystemBars());
    dialog.show();
  }

  private void applyAuthorSort(AuthorScreenState screen, FeedPage[] pageRef, String[] activeTab, Runnable[] render, String sort) {
    View overlay = authorOverlay;
    if (!ownsAuthorScreen(screen, overlay)) return;
    String requestedSort = normalizeSortParam(sort);
    feedRequests.cancel();
    screen.loadingMore = false;
    screen.worksScrollY = 0;
    activeTab[0] = "works";
    screen.activeTab = "works";
    String url = authorFeedUrl(screen.seed, 0, AUTHOR_PAGE_LIMIT, requestedSort);
    if (url.length() == 0) {
      screen.sort = requestedSort;
      pageRef[0] = sortedLocalAuthorPage(screen.seed, screen.sort);
      screen.page = pageRef[0].copy();
      hideStatus();
      if (render[0] != null) render[0].run();
      return;
    }
    screen.loadingMore = true;
    showStatus("正在按" + authorSortLabel(requestedSort) + "排序");
    long actionRevision = actionSnapshots.revision();
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(url, token);
      mainHandler.post(() -> {
        if (!token.isCurrent() || !ownsAuthorScreen(screen, overlay)) return;
        screen.loadingMore = false;
        hideStatus();
        if (!result.succeeded()) {
          showTransientStatus(result.publicMessage());
          if (render[0] != null) render[0].run();
          return;
        }
        FeedPage loaded = result.value;
        acceptServerActionSnapshots(loaded.items, actionRevision);
        actionPreferences.reconcile(loaded.items);
        screen.sort = requestedSort;
        if (loaded.items.isEmpty()) pageRef[0] = sortedLocalAuthorPage(screen.seed, screen.sort);
        else pageRef[0] = loaded;
        screen.page = pageRef[0].copy();
        if (render[0] != null) render[0].run();
      });
    });
  }

  private void loadMoreAuthorPage(AuthorScreenState screen, FeedPage[] pageRef, Runnable[] render) {
    View overlay = authorOverlay;
    if (!ownsAuthorScreen(screen, overlay)) return;
    FeedPage current = pageRef[0];
    if (screen.loadingMore || current == null || !current.hasMore) return;
    int offset = current.nextOffset();
    String url = authorFeedUrl(screen.seed, offset, AUTHOR_PAGE_LIMIT, screen.sort);
    if (url.length() == 0) return;
    screen.loadingMore = true;
    long actionRevision = actionSnapshots.revision();
    Log.i(TAG, "load author more author=" + displayAuthor(screen.seed) + " offset=" + offset + " sort=" + screen.sort);
    if (render[0] != null) render[0].run();
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(url, token);
      mainHandler.post(() -> {
        if (!token.isCurrent() || !ownsAuthorScreen(screen, overlay) || pageRef[0] != current) return;
        screen.loadingMore = false;
        if (!result.succeeded()) {
          showTransientStatus(result.publicMessage());
          if (render[0] != null) render[0].run();
          return;
        }
        FeedPage loaded = result.value;
        acceptServerActionSnapshots(loaded.items, actionRevision);
        actionPreferences.reconcile(loaded.items);
        if (!loaded.items.isEmpty()) {
          Set<String> seen = new HashSet<>();
          for (ShortVideoItem item : current.items) seen.add(item.id);
          int inserted = 0;
          for (ShortVideoItem item : loaded.items) {
            if (seen.contains(item.id)) continue;
            seen.add(item.id);
            current.items.add(item);
            inserted++;
          }
          int loadedEnd = loaded.offset + Math.max(loaded.limit, loaded.items.size());
          current.limit = Math.max(Math.max(current.limit, current.items.size()), loadedEnd - current.offset);
          current.total = Math.max(loaded.total, current.items.size());
          current.hasMore = loaded.hasMore;
          current.nextCursor = loaded.nextCursor;
          current.stats = loaded.stats == null || loaded.stats.isEmpty() ? FeedStats.fromItems(current.items) : loaded.stats;
          Log.i(TAG, "author loaded more inserted=" + inserted + " nextOffset=" + current.nextOffset() + " hasMore=" + current.hasMore);
        } else {
          current.hasMore = loaded.hasMore;
          current.nextCursor = loaded.nextCursor;
          Log.i(TAG, "author loaded more empty offset=" + offset);
        }
        pageRef[0] = current;
        screen.page = current.copy();
        if (render[0] != null) render[0].run();
      });
    });
  }

  private String authorSortLabel(String sort) {
    switch (normalizeSortParam(sort)) {
      case "publishedAsc": return "时间正序";
      case "liked": return "最近点赞";
      case "likes": return "点赞最多";
      case "likesAsc": return "点赞最少";
      case "comments": return "评论最多";
      case "duration": return "时长最长"; case "size": return "文件大小";
      default: return "时间倒序";
    }
  }

  private FeedPage localAuthorPage(ShortVideoItem seed) {
    FeedPage page = new FeedPage();
    for (ShortVideoItem item : videos) {
      if (!sameAuthor(seed, item)) continue;
      page.items.add(item);
    }
    if (page.items.isEmpty()) page.items.add(seed);
    page.total = page.items.size();
    page.limit = page.items.size();
    page.hasMore = false;
    page.stats = FeedStats.fromItems(page.items);
    return page;
  }

  private FeedPage sortedLocalAuthorPage(ShortVideoItem seed, String sort) {
    FeedPage page = localAuthorPage(seed);
    sortAuthorItems(page.items, sort);
    page.stats = FeedStats.fromItems(page.items);
    return page;
  }

  private void sortAuthorItems(List<ShortVideoItem> items, String sort) {
    sortShortVideoItems(items, sort);
  }

  private void sortShortVideoItems(List<ShortVideoItem> items, String sort) {
    Collections.sort(items, (left, right) -> {
      switch (normalizeSortParam(sort)) {
        case "publishedAsc":
          return left.publishedAt.compareTo(right.publishedAt);
        case "liked":
        case "published":
          return right.publishedAt.compareTo(left.publishedAt);
        case "likesAsc":
          return Long.compare(left.likes, right.likes);
        case "likes":
          return Long.compare(right.likes, left.likes);
        case "comments":
          return Long.compare(right.comments, left.comments);
        case "duration": return Long.compare(right.durationMs, left.durationMs);
        case "size": return Long.compare(right.sizeBytes, left.sizeBytes);
        default:
          return right.publishedAt.compareTo(left.publishedAt);
      }
    });
  }


  private boolean sameAuthor(ShortVideoItem left, ShortVideoItem right) {
    if (left == null || right == null) return false;
    if (left.authorSecUid.length() > 0 && right.authorSecUid.length() > 0) {
      return left.authorSecUid.equals(right.authorSecUid);
    }
    return left.author.length() > 0 && left.author.equals(right.author);
  }

  private boolean isSameVideo(ShortVideoItem left, ShortVideoItem right) {
    if (left == null || right == null) return false;
    if (left.id.length() > 0 && right.id.length() > 0 && left.id.equals(right.id)) return true;
    return left.awemeId.length() > 0 && right.awemeId.length() > 0 && left.awemeId.equals(right.awemeId);
  }

  private String authorHandleText(ShortVideoItem item) {
    String handle = item.authorShortId.length() > 0 ? item.authorShortId : item.authorUniqueId;
    if (handle.length() > 0) return "抖音号 " + handle;
    if (item.authorSecUid.length() > 0) return "抖音作者";
    return "本地作者";
  }

  private String authorMetaLineText(ShortVideoItem item) {
    List<String> parts = new ArrayList<>();
    String location = item.authorIpLocation.replaceFirst("^IP属地[:：]?\\s*", "").trim();
    if (location.length() > 0) parts.add("IP属地 " + location);
    if (item.authorAge > 0) parts.add(item.authorAge + "岁");
    if (item.authorVerification.length() > 0) parts.add(item.authorVerification);
    return joinParts(parts);
  }

  private LinearLayout authorProfileStatsRow(ShortVideoItem item) {
    LinearLayout row = new LinearLayout(this);
    row.setOrientation(LinearLayout.HORIZONTAL);
    row.setGravity(Gravity.CENTER);
    row.setPadding(0, dp(4), 0, dp(4));
    addAuthorProfileStat(row, "获赞", item.authorTotalFavorited);
    addAuthorProfileStat(row, "关注", item.authorFollowingCount);
    addAuthorProfileStat(row, "粉丝", item.authorFollowerCount);
    return row;
  }

  private void addAuthorProfileStat(LinearLayout row, String label, long value) {
    LinearLayout cell = new LinearLayout(this);
    cell.setOrientation(LinearLayout.HORIZONTAL);
    cell.setGravity(Gravity.CENTER);
    TextView strong = new TextView(this);
    strong.setText(compact(Math.max(0, value)));
    strong.setTextColor(0xFF161823);
    strong.setTextSize(17);
    strong.setTypeface(Typeface.DEFAULT_BOLD);
    strong.setGravity(Gravity.CENTER);
    TextView small = new TextView(this);
    small.setText(label);
    small.setTextColor(0xFF8A8F99);
    small.setTextSize(11);
    small.setGravity(Gravity.CENTER);
    small.setPadding(dp(4), 0, 0, 0);
    cell.addView(strong);
    cell.addView(small);
    row.addView(cell, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
  }

  private String joinParts(List<String> parts) {
    StringBuilder builder = new StringBuilder();
    for (String part : parts) {
      if (part == null || part.length() == 0) continue;
      if (builder.length() > 0) builder.append(" · ");
      builder.append(part);
    }
    return builder.toString();
  }

  private void renderAuthorStats(LinearLayout statsRow, FeedPage page) {
    statsRow.removeAllViews();
    FeedStats stats = page.stats == null ? FeedStats.fromItems(page.items) : page.stats;
    int total = Math.max(page.total, page.items.size());
    for (String[] item : new String[][] {
      { compact(total), "作品" },
      { compact(stats.likes), "点赞" },
      { compact(stats.comments), "评论" },
      { compact(stats.collects), "收藏" }
    }) {
      LinearLayout cell = new LinearLayout(this);
      cell.setOrientation(LinearLayout.VERTICAL);
      cell.setGravity(Gravity.CENTER);
      TextView value = new TextView(this);
      value.setText(item[0]);
      value.setTextColor(0xFF161823);
      value.setTextSize(17);
      value.setTypeface(Typeface.DEFAULT_BOLD);
      value.setGravity(Gravity.CENTER);
      TextView label = new TextView(this);
      label.setText(item[1]);
      label.setTextColor(0xFF8A8F99);
      label.setTextSize(11);
      label.setGravity(Gravity.CENTER);
      cell.addView(value);
      cell.addView(label);
      statsRow.addView(cell, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
    }
  }

  private void renderAuthorTabs(LinearLayout tabs, String activeTab, int worksTotal, AuthorTabCallback callback) {
    tabs.removeAllViews();
    String worksLabel = worksTotal > 0 ? "作品 " + compact(worksTotal) : "作品";
    tabs.addView(authorTabButton(worksLabel, "works", activeTab, callback), new LinearLayout.LayoutParams(0, dp(38), 1f));
    tabs.addView(authorTabButton("数据", "stats", activeTab, callback), new LinearLayout.LayoutParams(0, dp(38), 1f));
  }

  private View authorTabButton(String label, String value, String activeTab, AuthorTabCallback callback) {
    boolean active = value.equals(activeTab);
    FrameLayout cell = new FrameLayout(this);
    TextView button = new TextView(this);
    button.setText(label);
    button.setTextColor(active ? 0xFF161823 : 0xFF8A8F99);
    button.setTextSize(15);
    button.setTypeface(Typeface.DEFAULT_BOLD);
    button.setGravity(Gravity.CENTER);
    button.setBackgroundColor(Color.TRANSPARENT);
    cell.addView(button, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));
    if (active) {
      View indicator = new View(this);
      indicator.setBackground(roundedDrawable(0xFFFE2C55, dp(2)));
      FrameLayout.LayoutParams indicatorParams = new FrameLayout.LayoutParams(dp(24), dp(3), Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
      cell.addView(indicator, indicatorParams);
    }
    cell.setClickable(true);
    cell.setOnClickListener(view -> callback.onTab(value));
    return cell;
  }

  private View authorTabContent(AuthorScreenState screen, FeedPage page, String tab, Runnable loadMore, @Nullable Runnable onAuthorScroll) {
    if ("stats".equals(tab)) return authorStatsContent(screen, page);
    return authorWorksContent(screen, page, loadMore, onAuthorScroll);
  }

  private View authorWorksContent(AuthorScreenState screen, FeedPage page, Runnable loadMore, @Nullable Runnable onAuthorScroll) {
    ScrollView scroll = new ScrollView(this) {
      private float lastTouchY;

      @Override
      public boolean dispatchTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
          screen.worksGestureId += 1;
          screen.worksGestureDirection = 0;
          lastTouchY = event.getY();
        } else if (action == MotionEvent.ACTION_MOVE) {
          float deltaY = event.getY() - lastTouchY;
          if (Math.abs(deltaY) >= dp(2)) {
            screen.worksGestureDirection = deltaY > 0f ? 1 : -1;
            lastTouchY = event.getY();
          }
        }
        return super.dispatchTouchEvent(event);
      }
    };
    screen.worksScrollView = scroll;
    scroll.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
    scroll.setFillViewport(false);
    scroll.setVerticalScrollBarEnabled(false);
    scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
    scroll.setBackgroundColor(0xFFF7F8FA);
    LinearLayout wrap = new LinearLayout(this);
    wrap.setOrientation(LinearLayout.VERTICAL);
    GridLayout grid = new GridLayout(this);
    grid.setColumnCount(3);
    int gridHorizontalPadding = dp(17);
    grid.setPadding(gridHorizontalPadding, dp(6), gridHorizontalPadding, dp(8));
    int screenWidth = getResources().getDisplayMetrics().widthPixels;
    int tileWidth = Math.max(dp(92), (screenWidth - gridHorizontalPadding * 2) / 3);
    if (page.items.isEmpty()) {
      TextView empty = emptyPanel("没有本地作品");
      wrap.addView(empty, new LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      ));
      scroll.addView(wrap, new ScrollView.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      ));
      return scroll;
    }
    for (ShortVideoItem item : page.items) {
      grid.addView(authorVideoTile(item, tileWidth, page, screen));
    }
    wrap.addView(grid, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));
    if (page.hasMore) {
      TextView more = emptyPanel(screen.loadingMore ? "正在加载更多作品" : "继续下滑加载更多");
      more.setMinHeight(dp(72));
      wrap.addView(more, new LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      ));
    }
    scroll.addView(wrap, new ScrollView.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));
    scroll.setOnScrollChangeListener((view, scrollX, scrollY, oldScrollX, oldScrollY) -> {
      screen.worksScrollY = Math.max(0, scrollY);
      if (onAuthorScroll != null) onAuthorScroll.run();
      if (!page.hasMore || screen.loadingMore || loadMore == null) return;
      View child = scroll.getChildAt(0);
      if (child == null) return;
      int remaining = child.getBottom() - (scroll.getHeight() + scrollY);
      if (remaining < dp(260)) loadMore.run();
    });
    scroll.post(() -> {
      if (screen.worksScrollY > 0) scroll.scrollTo(0, screen.worksScrollY);
      if (onAuthorScroll != null) onAuthorScroll.run();
      if (!page.hasMore || screen.loadingMore || loadMore == null) return;
      View child = scroll.getChildAt(0);
      if (child != null && child.getHeight() <= scroll.getHeight() + dp(80)) loadMore.run();
    });
    return scroll;
  }

  private View authorStatsContent(AuthorScreenState screen, FeedPage page) {
    ShortVideoItem seed = currentAuthorItem(screen);
    ScrollView scroll = new ScrollView(this);
    scroll.setVerticalScrollBarEnabled(false);
    scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
    scroll.setBackgroundColor(0xFFF7F8FA);
    LinearLayout wrap = new LinearLayout(this);
    wrap.setOrientation(LinearLayout.VERTICAL);
    wrap.setPadding(0, dp(10), 0, dp(24));
    FeedStats stats = page.stats == null ? FeedStats.fromItems(page.items) : page.stats;
    int total = Math.max(page.total, page.items.size());
    wrap.addView(statRow("本地作品", compact(total)));
    wrap.addView(statRow("累计点赞", compact(stats.likes)));
    wrap.addView(statRow("累计评论", compact(stats.comments)));
    wrap.addView(statRow("累计收藏", compact(stats.collects)));
    wrap.addView(statRow("累计分享", compact(stats.shares)));
    if (stats.plays > 0) wrap.addView(statRow("累计播放", compact(stats.plays)));
    wrap.addView(statRow("总时长", longDuration(stats.durationMs)));
    ShortVideoItem top = topLikedVideo(page.items);
    if (top != null) wrap.addView(statRow("最高点赞", compact(top.likes) + " · " + shortTitle(top.title)));
    if (screen.hasPlaybackContext && seed != null) {
      wrap.addView(statRow("当前视频", shortTitle(seed.title)));
    }
    scroll.addView(wrap, new ScrollView.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));
    return scroll;
  }

  private View authorVideoTile(ShortVideoItem item, int width, FeedPage page, AuthorScreenState screen) {
    boolean current = screen.hasPlaybackContext && isSameVideo(item, currentAuthorItem(screen));
    LinearLayout tile = new LinearLayout(this);
    tile.setOrientation(LinearLayout.VERTICAL);
    tile.setPadding(dp(1), dp(1), dp(1), dp(2));
    tile.setClickable(true);
    tile.setBackgroundColor(Color.TRANSPARENT);
    tile.setOnClickListener(view -> {
      if (current) {
        showTransientStatus("正在观看这条");
        return;
      }
      openAuthorVideo(item, page, screen);
    });
    GridLayout.LayoutParams params = new GridLayout.LayoutParams();
    params.width = width;
    params.height = ViewGroup.LayoutParams.WRAP_CONTENT;
    tile.setLayoutParams(params);

    FrameLayout media = new FrameLayout(this);
    media.setBackgroundColor(0xFFE9ECF1);
    ImageView cover = new ImageView(this);
    cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
    media.addView(cover, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));
    if (item.coverUrl.length() > 0) {
      loadImageInto(cover, item.coverUrl, item.isGallery() ? "cover:" + item.id : "cover:" + normalVideoFrameKey(item));
    } else {
      cover.setImageBitmap(frameCache.get(item.isGallery() ? item.id : normalVideoFrameKey(item)));
    }
    boolean liked = isLiked(item);
    LinearLayout badge = new LinearLayout(this);
    badge.setOrientation(LinearLayout.HORIZONTAL);
    badge.setGravity(Gravity.CENTER_VERTICAL);
    badge.setBackgroundColor(Color.TRANSPARENT);

    ImageView heart = new ImageView(this);
    heart.setImageResource(liked ? R.drawable.ic_short_heart : R.drawable.ic_short_heart_outline);
    heart.setImageTintList(ColorStateList.valueOf(liked ? 0xFFFF2C55 : Color.WHITE));
    heart.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    badge.addView(heart, new LinearLayout.LayoutParams(dp(17), dp(17)));

    TextView likeCount = new TextView(this);
    likeCount.setText(compact(displayLikes(item)));
    likeCount.setTextColor(Color.WHITE);
    likeCount.setTextSize(11);
    likeCount.setTypeface(Typeface.DEFAULT_BOLD);
    likeCount.setIncludeFontPadding(false);
    LinearLayout.LayoutParams likeCountParams = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    );
    likeCountParams.leftMargin = dp(3);
    badge.addView(likeCount, likeCountParams);
    FrameLayout.LayoutParams badgeParams = new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.WRAP_CONTENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.LEFT | Gravity.BOTTOM
    );
    badgeParams.leftMargin = dp(6);
    badgeParams.bottomMargin = dp(6);
    media.addView(badge, badgeParams);
    if (current) {
      TextView currentBadge = new TextView(this);
      currentBadge.setText("当前");
      currentBadge.setTextColor(Color.WHITE);
      currentBadge.setTextSize(11);
      currentBadge.setTypeface(Typeface.DEFAULT_BOLD);
      currentBadge.setPadding(dp(7), dp(3), dp(7), dp(3));
      currentBadge.setBackground(roundedDrawable(0xFFFE2C55, dp(8)));
      FrameLayout.LayoutParams currentParams = new FrameLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT,
        Gravity.RIGHT | Gravity.TOP
      );
      currentParams.rightMargin = dp(5);
      currentParams.topMargin = dp(5);
      media.addView(currentBadge, currentParams);
    }
    tile.addView(media, new LinearLayout.LayoutParams(width - dp(2), Math.round((width - dp(2)) * 1.34f)));
    return tile;
  }

  private ShortVideoItem currentAuthorItem(AuthorScreenState screen) {
    if (screen != null && screen.currentItem != null) return screen.currentItem;
    return screen == null ? null : screen.seed;
  }

  private TextView statRow(String label, String value) {
    TextView row = new TextView(this);
    row.setText(label + "  " + value);
    row.setTextColor(0xFF161823);
    row.setTextSize(14);
    row.setTypeface(Typeface.DEFAULT_BOLD);
    row.setGravity(Gravity.CENTER_VERTICAL);
    row.setPadding(dp(12), 0, dp(12), 0);
    row.setBackground(roundedDrawable(0xFFFFFFFF, dp(8)));
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(44)
    );
    params.bottomMargin = dp(8);
    row.setLayoutParams(params);
    return row;
  }

  private TextView emptyPanel(String text) {
    TextView empty = new TextView(this);
    empty.setText(text);
    empty.setTextColor(0xFF8A8F99);
    empty.setTextSize(14);
    empty.setGravity(Gravity.CENTER);
    empty.setTypeface(Typeface.DEFAULT_BOLD);
    empty.setMinHeight(dp(180));
    return empty;
  }

  private void openAuthorVideo(ShortVideoItem item, FeedPage page, AuthorScreenState authorScreen) {
    String url = authorFeedUrl(authorScreen.seed, 0, AUTHOR_PAGE_LIMIT, authorScreen.sort);
    if (url.length() == 0) return;
    pushCurrentScreen();
    FeedPage feed = page.copy();
    if (feed.items.isEmpty()) feed.items.add(item);
    int target = findVideoIndex(feed.items, item.id);
    if (target < 0) {
      feed.items.add(item);
      target = feed.items.size() - 1;
    }
    renderFeedScreen(new FeedScreenState(feed.items, url, feed.nextOffset(), feed.nextCursor, feed.hasMore, target));
  }

  private int findVideoIndex(List<ShortVideoItem> source, String id) {
    for (int i = 0; i < source.size(); i++) {
      if (source.get(i).id.equals(id)) return i;
    }
    return -1;
  }

  private int findVideoIndex(List<ShortVideoItem> source, ShortVideoItem target) {
    if (target == null) return -1;
    for (int i = 0; i < source.size(); i++) {
      if (isSameVideo(source.get(i), target)) return i;
    }
    return -1;
  }

  private void switchToAuthorFeed(AuthorScreenState authorScreen) {
    String url = authorFeedUrl(authorScreen.seed, 0, AUTHOR_PAGE_LIMIT, authorScreen.sort);
    if (url.length() == 0) return;
    pushCurrentScreen();
    FeedPage feed = authorScreen.page == null ? localAuthorPage(authorScreen.seed) : authorScreen.page.copy();
    if (feed.items.isEmpty()) feed.items.add(authorScreen.seed);
    ShortVideoItem target = currentAuthorItem(authorScreen);
    int startIndex = findVideoIndex(feed.items, target);
    if (startIndex < 0 && sameAuthor(authorScreen.seed, target)) {
      feed.items.add(target);
      startIndex = feed.items.size() - 1;
    }
    renderFeedScreen(new FeedScreenState(feed.items, url, feed.nextOffset(), feed.nextCursor, feed.hasMore, Math.max(0, startIndex)));
  }

  private String authorFeedUrl(ShortVideoItem seed, int offset, int limit, String sort) {
    if (seed == null || seed.authorSecUid.length() == 0) return "";
    String base = baseFromUrl(pendingFeedUrl != null && pendingFeedUrl.length() > 0 ? pendingFeedUrl : seed.streamUrl);
    if (base.length() == 0) return "";
    return Uri.parse(base + "/api/short-videos").buildUpon()
      .appendQueryParameter("author", seed.authorSecUid)
      .appendQueryParameter("source", "all")
      .appendQueryParameter("sort", normalizeSortParam(sort))
      .appendQueryParameter("facets", "0")
      .appendQueryParameter("stats", "0")
      .appendQueryParameter("offset", String.valueOf(Math.max(0, offset)))
      .appendQueryParameter("limit", String.valueOf(Math.max(1, limit)))
      .build()
      .toString();
  }

  private String currentFeedSort() {
    try {
      Uri uri = Uri.parse(pendingFeedUrl == null ? "" : pendingFeedUrl);
      return normalizeSortParam(uri.getQueryParameter("sort"));
    } catch (Exception ignored) {
      return "published";
    }
  }

  private String normalizeSortParam(String value) {
    String sort = value == null ? "" : value.trim();
    switch (sort) {
      case "liked":
      case "published":
      case "publishedAsc":
      case "likes":
      case "likesAsc":
      case "comments":
      case "duration": case "size":
        return sort;
      default:
        return "published";
    }
  }

  private View authorAvatarView(ShortVideoItem item, int size) {
    FrameLayout wrap = new FrameLayout(this);
    TextView fallback = new TextView(this);
    fallback.setText(initials(item.author));
    fallback.setTextColor(Color.WHITE);
    fallback.setTextSize(20);
    fallback.setTypeface(Typeface.DEFAULT_BOLD);
    fallback.setGravity(Gravity.CENTER);
    fallback.setBackground(circleDrawable(0xFF8E96A3));
    setCircleClip(fallback);
    wrap.addView(fallback, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
    if (item.authorAvatarUrl.length() > 0) {
      ImageView image = new ImageView(this);
      image.setScaleType(ImageView.ScaleType.CENTER_CROP);
      image.setBackground(circleDrawable(0xFF8E96A3));
      setCircleClip(image);
      wrap.addView(image, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
      loadImageInto(image, item.authorAvatarUrl, item.authorSecUid.length() > 0 ? "avatar:" + item.authorSecUid : item.authorAvatarUrl);
    }
    return wrap;
  }

  private void loadImageInto(ImageView image, String url, String cacheKey) {
    if (destroying) return;
    String asset = cacheKey == null ? "" : cacheKey;
    String key = "thumbnail:" + asset.length() + ":" + asset + url;
    Bitmap cached = frameCache.get(key);
    image.setTag(key);
    if (cached != null) {
      image.setImageBitmap(cached);
      return;
    }
    Set<ImageView> targets = thumbnailTargets.get(key);
    if (targets != null) {
      targets.add(image);
      return;
    }
    targets = Collections.newSetFromMap(new WeakHashMap<>());
    targets.add(image);
    thumbnailTargets.put(key, targets);
    executor.execute(() -> {
      Bitmap bitmap = loadBitmap(url, THUMBNAIL_MAX_SIZE, THUMBNAIL_MAX_SIZE);
      mainHandler.post(() -> {
        Set<ImageView> listeners = thumbnailTargets.remove(key);
        if (destroying || listeners == null || bitmap == null) return;
        frameCache.put(key, bitmap);
        for (ImageView target : listeners) {
          if (key.equals(target.getTag())) target.setImageBitmap(bitmap);
        }
      });
    });
  }

  private ShortVideoItem topLikedVideo(List<ShortVideoItem> items) {
    ShortVideoItem top = null;
    for (ShortVideoItem item : items) {
      if (top == null || item.likes > top.likes) top = item;
    }
    return top;
  }

  private String displayAuthor(ShortVideoItem item) {
    return item.author.length() > 0 ? item.author : "未知作者";
  }

  private String initials(String value) {
    String text = value == null ? "" : value.trim();
    if (text.length() == 0) return "?";
    return text.substring(0, Math.min(1, text.length())).toUpperCase(Locale.CHINA);
  }

  private String shortTitle(String value) {
    String text = value == null ? "" : value.trim().replaceAll("\\s+", " ");
    if (text.length() == 0) return "无标题";
    return text.length() > 24 ? text.substring(0, 24) + "..." : text;
  }

  private String longDuration(long ms) {
    long seconds = Math.max(0, ms / 1000);
    long hours = seconds / 3600;
    long minutes = (seconds % 3600) / 60;
    if (hours > 0) return hours + "小时" + minutes + "分";
    if (minutes > 0) return minutes + "分钟";
    return seconds + "秒";
  }

  private TextView iconText(String text, int textSize, int backgroundColor) {
    TextView view = new TextView(this);
    view.setText(text);
    view.setTextColor(Color.WHITE);
    view.setTextSize(textSize);
    view.setGravity(Gravity.CENTER);
    view.setTypeface(Typeface.DEFAULT_BOLD);
    view.setBackground(circleDrawable(backgroundColor));
    return view;
  }

  private GradientDrawable circleDrawable(int color) {
    GradientDrawable drawable = new GradientDrawable();
    drawable.setShape(GradientDrawable.OVAL);
    drawable.setColor(color);
    return drawable;
  }

  private GradientDrawable roundedDrawable(int color, int radius) {
    GradientDrawable drawable = new GradientDrawable();
    drawable.setColor(color);
    drawable.setCornerRadius(radius);
    return drawable;
  }

  private void setCircleClip(View view) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) return;
    view.setClipToOutline(true);
    view.setOutlineProvider(new ViewOutlineProvider() {
      @Override
      public void getOutline(View target, Outline outline) {
        outline.setOval(0, 0, target.getWidth(), target.getHeight());
      }
    });
  }

  private interface AuthorTabCallback {
    void onTab(String value);
  }

  private String baseFromUrl(String value) {
    try {
      Uri uri = Uri.parse(value);
      return uri.buildUpon().encodedPath("").encodedQuery(null).fragment(null).build().toString().replaceAll("/$", "");
    } catch (Exception ignored) {
      return "";
    }
  }

  private void hideSystemBars() {
    Window window = getWindow();
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
      WindowManager.LayoutParams attrs = window.getAttributes();
      attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
      window.setAttributes(attrs);
    }
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.LOLLIPOP) {
      window.setStatusBarColor(Color.TRANSPARENT);
      window.setNavigationBarColor(Color.TRANSPARENT);
    }
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
      window.setDecorFitsSystemWindows(false);
      View decorView = window.peekDecorView();
      if (decorView == null) return;
      WindowInsetsController controller = decorView.getWindowInsetsController();
      if (controller != null) {
        controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
      }
    } else {
      window.getDecorView().setSystemUiVisibility(
        View.SYSTEM_UI_FLAG_FULLSCREEN |
          View.SYSTEM_UI_FLAG_HIDE_NAVIGATION |
          View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
          View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
          View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION |
          View.SYSTEM_UI_FLAG_LAYOUT_STABLE
      );
    }
  }

  private int dp(int value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  private String compact(long value) {
    if (value >= 10000) return String.format(Locale.CHINA, "%.1f万", value / 10000.0);
    return String.valueOf(value);
  }

  private String formatPlaybackTime(long valueMs) {
    long totalSeconds = Math.max(0, valueMs) / 1000;
    long hours = totalSeconds / 3600;
    long minutes = (totalSeconds % 3600) / 60;
    long seconds = totalSeconds % 60;
    if (hours > 0) return String.format(Locale.CHINA, "%d:%02d:%02d", hours, minutes, seconds);
    return String.format(Locale.CHINA, "%d:%02d", minutes, seconds);
  }

  private void bindRail(ShortVideoHolder holder, ShortVideoItem item) {
    holder.rail.removeAllViews();
    holder.rail.addView(authorAvatarButton(item));
    holder.rail.addView(metric(R.drawable.ic_short_heart, displayLikes(item), isLiked(item), "点赞", view -> toggleLike(item)));
    holder.rail.addView(metric(R.drawable.ic_short_comment, item.comments, false, "评论", view -> commentsController.show(item)));
    holder.rail.addView(metric(R.drawable.ic_short_star, displayCollects(item), isCollected(item), "收藏", view -> toggleCollected(item), 0xFFFFD54F));
    holder.rail.addView(metric(R.drawable.ic_short_share, item.shares, false, "分享", view -> shareVideo(item)));
    if (item.isGallery() && item.sound.isPlayable()) {
      GallerySoundCallback soundOwner = captureGallerySoundCallback(gallerySoundPlayer);
      boolean soundFailed = isGallerySoundFailed(item);
      String soundAction = soundFailed ? (muted ? "开声重试" : "重试配乐") : (muted ? "静音" : "配乐");
      holder.rail.addView(railAction(android.R.drawable.ic_lock_silent_mode_off, soundAction, view -> handleGallerySoundAction(item, soundOwner)));
    }
  }

  private void pauseForCommentsOverlay() {
    rememberCheckpointOverlay();
    pauseGalleryContinuation();
    cancelStageGestures();
    cancelGalleryAutoAdvance();
    commentsAudioInterruptionGeneration = feedPlayback.audioInterruptionGeneration();
    commentsPausedIndex = currentIndex;
    commentsPausedItemId = currentIndex >= 0 && currentIndex < videos.size() ? videos.get(currentIndex).id : null;
    commentsPausedHolder = attachedHolders.get(currentIndex);
    commentsPausedVideo = activePlayer;
    commentsPausedGallerySegment = gallerySegmentPlayer;
    commentsPausedGallerySound = gallerySoundPlayer;
    commentsVideoSourceOwner = overlayPlaybackSourceOwner(commentsPausedVideo);
    commentsSegmentSourceOwner = overlayPlaybackSourceOwner(commentsPausedGallerySegment);
    commentsSoundSourceOwner = overlayPlaybackSourceOwner(commentsPausedGallerySound);
    commentsResumeVideo = commentsPausedVideo != null && commentsPausedVideo.getPlayWhenReady() && commentsPausedVideo.getPlaybackState() != Player.STATE_ENDED;
    commentsResumeGallerySegment = commentsPausedGallerySegment != null && commentsPausedGallerySegment.getPlayWhenReady() && commentsPausedGallerySegment.getPlaybackState() != Player.STATE_ENDED;
    commentsResumeGallerySound = commentsPausedGallerySound != null && commentsPausedGallerySound.getPlayWhenReady() && commentsPausedGallerySound.getPlaybackState() != Player.STATE_ENDED;
    if (commentsPausedVideo != null) commentsPausedVideo.pause();
    if (commentsPausedGallerySegment != null) commentsPausedGallerySegment.pause();
    if (commentsPausedGallerySound != null) commentsPausedGallerySound.pause();
    refreshScreenAwake();
    stopProgressUpdates();
    Log.i(TAG, "comments open index=" + commentsPausedIndex + " video=" + commentsResumeVideo
      + " segment=" + commentsResumeGallerySegment + " sound=" + commentsResumeGallerySound);
  }

  private void resumeAfterCommentsOverlay(boolean restorePlayback) {
    ExoPlayer pausedVideo = commentsPausedVideo;
    ExoPlayer pausedSegment = commentsPausedGallerySegment;
    ExoPlayer pausedSound = commentsPausedGallerySound;
    boolean resumeVideo = commentsResumeVideo;
    boolean resumeSegment = commentsResumeGallerySegment;
    boolean resumeSound = commentsResumeGallerySound;
    int pausedIndex = commentsPausedIndex;
    String itemId = commentsPausedItemId;
    ShortVideoHolder holder = commentsPausedHolder;
    Object videoSource = commentsVideoSourceOwner, segmentSource = commentsSegmentSourceOwner, soundSource = commentsSoundSourceOwner;
    commentsPausedVideo = null;
    commentsPausedGallerySegment = null;
    commentsPausedGallerySound = null;
    commentsResumeVideo = false;
    commentsResumeGallerySegment = false;
    commentsResumeGallerySound = false;
    commentsPausedIndex = -1;
    commentsPausedItemId = null;
    commentsPausedHolder = null;
    commentsVideoSourceOwner = commentsSegmentSourceOwner = commentsSoundSourceOwner = null;
    boolean sameWork = restorePlayback && activityResumed && !destroying && !isFinishing() && !commentsOpen() && !feedSearchOpen()
      && currentIndex == pausedIndex && authorOverlay == null && itemId != null && holder != null && currentIndex >= 0 && currentIndex < videos.size()
      && itemId.equals(videos.get(currentIndex).id) && attachedHolders.get(pausedIndex) == holder;
    boolean restoreAudio = sameWork && commentsAudioInterruptionGeneration == feedPlayback.audioInterruptionGeneration();
    if (restoreAudio && pausedVideo == activePlayer && overlayPlaybackSourceOwner(pausedVideo) == videoSource
      && feedPlayback.restoreOverlayPlayback(pausedVideo, false, itemId, commentsAudioInterruptionGeneration, resumeVideo) && resumeVideo) startProgressUpdates();
    if (restoreAudio && pausedSegment != pausedVideo && pausedSegment == gallerySegmentPlayer && overlayPlaybackSourceOwner(pausedSegment) == segmentSource)
      feedPlayback.restoreOverlayPlayback(pausedSegment, false, itemId, commentsAudioInterruptionGeneration, resumeSegment);
    if (restoreAudio && pausedSound == gallerySoundPlayer && overlayPlaybackSourceOwner(pausedSound) == soundSource)
      feedPlayback.restoreOverlayPlayback(pausedSound, true, itemId, commentsAudioInterruptionGeneration, resumeSound);
    if (sameWork) resumeGalleryAutoAdvanceIfNeeded();
    if (sameWork) flushGalleryContinuation();
    if (sameWork) restoreGalleryPlaybackStatus();
    Log.i(TAG, "comments close restore=" + sameWork + " video=" + resumeVideo
      + " segment=" + resumeSegment + " sound=" + resumeSound);
  }

  private void suppressPlaybackAccessibility(boolean suppressed) {
    int descendants = suppressed ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO;
    int single = suppressed ? View.IMPORTANT_FOR_ACCESSIBILITY_NO : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO;
    if (pager != null) pager.setImportantForAccessibility(descendants);
    if (topSearchButton != null) topSearchButton.setImportantForAccessibility(single);
    if (topBackButton != null) topBackButton.setImportantForAccessibility(single);
  }

  private void showPlaybackToolbar(ShortVideoItem item) {
    if (item == null) return;
    clearPendingStageTap();
    dismissPlaybackToolbar();
    cancelGalleryAutoAdvance();

    final List<Runnable> toolbarActions = new ArrayList<>();
    final LinearLayout[] rowRef = new LinearLayout[1];
    FrameLayout overlay = new FrameLayout(this) {
      @Override
      public boolean dispatchTouchEvent(MotionEvent event) {
        if (event != null && event.getActionMasked() == MotionEvent.ACTION_UP) {
          LinearLayout actionRow = rowRef[0];
          if (actionRow != null) {
            float rawX = event.getRawX();
            float rawY = event.getRawY();
            for (int i = 0; i < actionRow.getChildCount() && i < toolbarActions.size(); i++) {
              View child = actionRow.getChildAt(i);
              int[] location = new int[2];
              child.getLocationOnScreen(location);
              if (rawX >= location[0] && rawX <= location[0] + child.getWidth()
                && rawY >= location[1] && rawY <= location[1] + child.getHeight()) {
                toolbarActions.get(i).run();
                return true;
              }
            }
          }
          dismissPlaybackToolbar();
        }
        return true;
      }
    };
    overlay.setClickable(true);
    overlay.setFocusable(true);
    overlay.setBackgroundColor(0x66000000);

    LinearLayout sheet = new LinearLayout(this);
    sheet.setOrientation(LinearLayout.VERTICAL);
    sheet.setPadding(dp(16), dp(10), dp(16), dp(18));
    sheet.setBackground(roundedDrawable(0xF21B1D25, dp(20)));
    sheet.setClickable(true);
    sheet.setFocusable(true);
    sheet.setOnClickListener(view -> {});

    View handle = new View(this);
    handle.setBackground(roundedDrawable(0x66FFFFFF, dp(2)));
    LinearLayout.LayoutParams handleParams = new LinearLayout.LayoutParams(dp(42), dp(4));
    handleParams.gravity = Gravity.CENTER_HORIZONTAL;
    handleParams.bottomMargin = dp(12);
    sheet.addView(handle, handleParams);

    LinearLayout row = new LinearLayout(this);
    row.setOrientation(LinearLayout.HORIZONTAL);
    row.setGravity(Gravity.CENTER);
    rowRef[0] = row;
    sheet.addView(row, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(72)
    ));

    String originalUrl = NativeShortVideoLinks.originalUrl(item);
    String shareUrl = NativeShortVideoLinks.shareUrl(item);
    ShortVideoHolder holder = attachedHolders.get(currentIndex);
    GalleryMedia activeGalleryMedia = item.isGallery() && holder != null ? galleryMediaAt(item, holder.galleryIndex) : null;
    if (item.isGallery() && (activeGalleryMedia == null || !activeGalleryMedia.isVideo())) {
      boolean zoomed = holder != null && holder.galleryZoomScale > 1.001f;
      Runnable zoomAction = () -> {
        dismissPlaybackToolbar();
        ShortVideoHolder live = attachedHolders.get(currentIndex);
        if (live == null || currentIndex < 0 || currentIndex >= videos.size() || !videos.get(currentIndex).isGallery()) return;
        if (live.galleryZoomScale > 1.001f) animateGalleryZoomReset(live, true);
        else {
          applyGalleryZoom(live, 2.5f, live.cover.getWidth() / 2f, live.cover.getHeight() / 2f);
          showTransientStatus("已放大到 2.5 倍，拖动查看细节");
        }
      };
      toolbarActions.add(zoomAction);
      row.addView(toolbarButton(android.R.drawable.ic_menu_zoom, zoomed ? "复位" : "放大", zoomed ? "原图" : "看细节", zoomed, view -> zoomAction.run()));
    } else {
      Runnable muteAction = () -> {
        dismissPlaybackToolbar();
        toggleMuted();
      };
      toolbarActions.add(muteAction);
      row.addView(toolbarButton(
        muted ? android.R.drawable.ic_lock_silent_mode : android.R.drawable.ic_lock_silent_mode_off,
        muted ? "开声" : "静音",
        muted ? "静音中" : "有声",
        muted,
        view -> muteAction.run()
      ));

      Runnable fitModeAction = () -> {
        dismissPlaybackToolbar();
        toggleVideoFitMode();
      };
      toolbarActions.add(fitModeAction);
      row.addView(toolbarButton(
        android.R.drawable.ic_menu_view,
        videoFitMode ? "自适应" : "裁切",
        videoFitMode ? "点按裁切" : "点按适应",
        videoFitMode,
        view -> fitModeAction.run()
      ));
    }

    Runnable autoNextAction = () -> {
      dismissPlaybackToolbar();
      toggleAutoNext();
    };
    toolbarActions.add(autoNextAction);
    row.addView(toolbarButton(
      autoNext ? android.R.drawable.ic_media_next : android.R.drawable.ic_popup_sync,
      autoNext ? "连播" : "循环",
      autoNext ? "下一条" : "单条",
      autoNext,
      view -> autoNextAction.run()
    ));

    Runnable clearAction = () -> {
      dismissPlaybackToolbar();
      setControlsHidden(!controlsHidden, true);
    };
    toolbarActions.add(clearAction);
    row.addView(toolbarButton(
      controlsHidden ? android.R.drawable.ic_menu_view : android.R.drawable.ic_menu_close_clear_cancel,
      controlsHidden ? "显示" : "清屏",
      controlsHidden ? "恢复" : "隐藏",
      controlsHidden,
      view -> clearAction.run()
    ));

    Runnable moreAction = () -> {
      dismissPlaybackToolbar();
      showMoreActions(item, shareUrl, originalUrl);
    };
    toolbarActions.add(moreAction);
    row.addView(toolbarButton(android.R.drawable.ic_menu_manage, "更多", "操作", false, view -> moreAction.run()));

    overlay.addView(sheet, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT,
      Gravity.BOTTOM
    ));
    playbackToolbarOverlay = overlay;
    refreshScreenAwake();
    rootView.addView(overlay, new FrameLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    ));
    sheet.setTranslationY(dp(120));
    sheet.setAlpha(0.72f);
    sheet.animate()
      .translationY(0f)
      .alpha(1f)
      .setDuration(220)
      .setInterpolator(GALLERY_SETTLE_INTERPOLATOR)
      .start();
    hideSystemBars();
  }

  private void dismissPlaybackToolbar() {
    if (playbackToolbarOverlay == null || rootView == null) return;
    rootView.removeView(playbackToolbarOverlay);
    playbackToolbarOverlay = null;
    refreshScreenAwake();
    flushGalleryContinuation();
    resumeGalleryAutoAdvanceIfNeeded();
    restoreGalleryPlaybackStatus();
    hideSystemBars();
  }

  private LinearLayout toolbarButton(int iconRes, String title, String subtitle, boolean active, View.OnClickListener listener) {
    LinearLayout view = new LinearLayout(this);
    view.setOrientation(LinearLayout.VERTICAL);
    view.setGravity(Gravity.CENTER);
    view.setPadding(dp(4), dp(7), dp(4), dp(6));
    view.setBackground(roundedDrawable(0xFF2A2D37, dp(14)));

    ImageView icon = new ImageView(this);
    icon.setImageResource(iconRes);
    icon.setColorFilter(active ? 0xFFFE2C55 : Color.WHITE);
    icon.setContentDescription(null);
    view.addView(icon, new LinearLayout.LayoutParams(dp(24), dp(24)));

    TextView titleView = new TextView(this);
    titleView.setText(title);
    titleView.setTextColor(active ? 0xFFFE6A86 : Color.WHITE);
    titleView.setTextSize(13);
    titleView.setTypeface(Typeface.DEFAULT_BOLD);
    titleView.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    );
    titleParams.topMargin = dp(3);
    view.addView(titleView, titleParams);

    TextView subtitleView = new TextView(this);
    subtitleView.setText(subtitle);
    subtitleView.setTextColor(0xFFB9BDC8);
    subtitleView.setTextSize(10);
    subtitleView.setGravity(Gravity.CENTER);
    view.addView(subtitleView, new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.WRAP_CONTENT
    ));

    view.setClickable(true);
    view.setFocusable(true);
    view.setContentDescription(title + "，" + subtitle + (active ? "，已开启" : ""));
    view.setOnClickListener(listener);
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
    params.leftMargin = dp(4);
    params.rightMargin = dp(4);
    view.setLayoutParams(params);
    return view;
  }

  private void showMoreActions(ShortVideoItem item, String shareUrl, String originalUrl) {
    List<String> labels = new ArrayList<>();
    List<Runnable> actions = new ArrayList<>();
    if (shareUrl.length() > 0) {
      labels.add("分享短视频");
      actions.add(() -> shareVideo(item));
    }
    if (originalUrl.length() > 0) {
      labels.add("打开抖音原视频");
      actions.add(() -> openOriginalVideo(item));
    }
    if (item.author.length() > 0 || item.authorSecUid.length() > 0) {
      labels.add("查看作者主页");
      actions.add(() -> showAuthorPanel(item));
    }
    String authorUrl = authorOriginalUrl(item);
    if (authorUrl.length() > 0) {
      labels.add("打开抖音作者页");
      actions.add(() -> openAuthorOriginal(item));
    }
    labels.add("排序作品流");
    actions.add(this::showFeedSortDialog);
    labels.add(controlsHidden ? "显示控件" : "清屏观看");
    actions.add(() -> setControlsHidden(!controlsHidden, true));
    labels.add("删除当前短视频");
    actions.add(() -> confirmDeleteVideo(item, false));
    labels.add("删除同组短视频");
    actions.add(() -> confirmDeleteVideo(item, true));
    AlertDialog dialog = new AlertDialog.Builder(this)
      .setTitle("更多操作")
      .setItems(labels.toArray(new CharSequence[0]), (ignored, which) -> {
        if (which >= 0 && which < actions.size()) actions.get(which).run();
      })
      .setNegativeButton("取消", null)
      .create();
    dialog.setOnDismissListener(ignored -> hideSystemBars());
    dialog.show();
  }

  private void showFeedSortDialog() {
    String[] labels = new String[] { "时间倒序", "时间正序", "最近点赞", "点赞最多", "点赞最少", "评论最多", "时长最长", "文件大小" };
    String[] values = new String[] { "published", "publishedAsc", "liked", "likes", "likesAsc", "comments", "duration", "size" };
    String current = currentFeedSort();
    int checked = 0;
    for (int i = 0; i < values.length; i++) {
      if (values[i].equals(current)) {
        checked = i;
        break;
      }
    }
    AlertDialog dialog = new AlertDialog.Builder(this)
      .setTitle("作品流排序")
      .setSingleChoiceItems(labels, checked, (choice, which) -> {
        choice.dismiss();
        if (which < 0 || which >= values.length) return;
        applyFeedSort(values[which]);
      })
      .setNegativeButton("取消", null)
      .create();
    dialog.setOnDismissListener(ignored -> hideSystemBars());
    dialog.show();
  }

  private void applyFeedSort(String sort) {
    cancelVideoPrefetch();
    String normalized = normalizeSortParam(sort);
    String sortedUrl = feedUrlWithSort(pendingFeedUrl, normalized);
    if (sortedUrl.length() == 0) {
      applyLocalFeedSort(normalized, "已按" + authorSortLabel(normalized) + "本地排序");
      return;
    }
    showStatus("正在按" + authorSortLabel(normalized) + "排序");
    long replacementGeneration = feedPaging.beginFeedReplacement(sortedUrl);
    long actionRevision = actionSnapshots.revision();
    loadingMoreVideos = true;
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(sortedUrl, token);
      mainHandler.post(() -> {
        if (!token.isCurrent()) return;
        if (!feedPaging.finishFeedReplacement(replacementGeneration, sortedUrl)) return;
        loadingMoreVideos = feedPaging.isLoading();
        if (!result.succeeded()) {
          feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
          showFeedReadRetry(result.publicMessage(), () -> {
            if (token.isCurrent()) applyFeedSort(normalized);
          });
          return;
        }
        FeedPage page = result.value;
        if (page.items.isEmpty()) {
          applyLocalFeedSort(normalized, "已按" + authorSortLabel(normalized) + "本地排序");
          return;
        }
        acceptServerActionSnapshots(page.items, actionRevision);
        replaceFeedWithPage(page, sortedUrl, 0);
        showTransientStatus("已按" + authorSortLabel(normalized) + "排序");
      });
    });
  }

  private void applyLocalFeedSort(String sort, String message) {
    if (videos.isEmpty()) {
      showTransientStatus("没有可排序的作品");
      return;
    }
    FeedPage page = new FeedPage();
    page.items.addAll(videos);
    sortShortVideoItems(page.items, sort);
    page.total = page.items.size();
    page.limit = page.items.size();
    page.offset = 0;
    page.hasMore = false;
    page.stats = FeedStats.fromItems(page.items);
    replaceFeedWithPage(page, pendingFeedUrl, 0);
    showTransientStatus(message);
  }

  private void replaceFeedWithPage(FeedPage page, String feedUrl, int startIndex) {
    resetFeedScreen(new FeedScreenState(page.items, feedUrl, page.nextOffset(), page.nextCursor, page.hasMore, startIndex), true);
    if (videos.isEmpty()) {
      showStatus("没有可播放的短视频");
      return;
    }
    startPlaybackAt(Math.max(0, Math.min(startIndex, videos.size() - 1)));
  }

  private String feedUrlWithSort(String feedUrl, String sort) {
    String raw = feedUrl == null ? "" : feedUrl.trim();
    if (raw.length() == 0) return "";
    try {
      Uri.Builder builder = feedUrlWithoutParameters(raw, "offset", "cursor", "limit", "sort");
      builder.appendQueryParameter("sort", normalizeSortParam(sort));
      builder.appendQueryParameter("offset", "0");
      builder.appendQueryParameter("limit", String.valueOf(SEARCH_PAGE_LIMIT));
      return builder.build().toString();
    } catch (Exception ignored) {
      return "";
    }
  }

  private void applyFeedSearch(String query) {
    cancelVideoPrefetch();
    String normalizedQuery = query == null ? "" : query.trim();
    if (normalizedQuery.equals(currentFeedQuery())) return;
    String searchUrl = feedUrlWithQuery(pendingFeedUrl, normalizedQuery);
    if (searchUrl.length() == 0) {
      showTransientStatus("没有可用的搜索接口");
      return;
    }
    ScreenState returnScreen = captureCurrentScreen();
    showStatus(normalizedQuery.length() > 0 ? "正在搜索“" + normalizedQuery + "”" : "正在恢复全部作品");
    long replacementGeneration = feedPaging.beginFeedReplacement(searchUrl);
    long actionRevision = actionSnapshots.revision();
    loadingMoreVideos = true;
    feedRequests.replace(token -> {
      NativeShortVideoFeedPaging.ReadResult<FeedPage> result = readFeedPage(searchUrl, token);
      mainHandler.post(() -> {
        if (!token.isCurrent()) return;
        if (!feedPaging.finishFeedReplacement(replacementGeneration, searchUrl)) return;
        loadingMoreVideos = feedPaging.isLoading();
        if (!result.succeeded()) {
          feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
          showFeedReadRetry(result.publicMessage(), () -> {
            if (token.isCurrent()) applyFeedSearch(normalizedQuery);
          });
          return;
        }
        FeedPage page = result.value;
        acceptServerActionSnapshots(page.items, actionRevision);
        if (page.items.isEmpty()) {
          feedPaging.replaceFeed(pendingFeedUrl, nextFeedCursor, hasMoreVideos);
          showTransientStatus(normalizedQuery.length() > 0 ? "没有找到相关短视频" : "没有可播放的短视频");
          return;
        }
        if (returnScreen != null) navigationStack.add(returnScreen);
        replaceFeedWithPage(page, searchUrl, 0);
        showTransientStatus(normalizedQuery.length() > 0 ? "搜索到 " + page.total + " 条" : "已恢复全部作品");
      });
    });
  }

  private String feedUrlWithQuery(String feedUrl, String query) {
    String raw = feedUrl == null ? "" : feedUrl.trim();
    if (raw.length() == 0) {
      String base = apiBase();
      if (base.length() == 0) return "";
      raw = Uri.parse(base).buildUpon().appendPath("api").appendPath("short-videos")
        .appendQueryParameter("facets", "0")
        .appendQueryParameter("stats", "0")
        .appendQueryParameter("users", "0")
        .build().toString();
    }
    try {
      Uri.Builder builder = feedUrlWithoutParameters(raw, "q", "offset", "cursor", "limit");
      if (query != null && query.trim().length() > 0) builder.appendQueryParameter("q", query.trim());
      builder.appendQueryParameter("offset", "0");
      builder.appendQueryParameter("limit", String.valueOf(SEARCH_PAGE_LIMIT));
      return builder.build().toString();
    } catch (Exception ignored) {
      return "";
    }
  }

  private String currentFeedQuery() {
    String raw = pendingFeedUrl == null ? "" : pendingFeedUrl.trim();
    if (raw.length() == 0) return "";
    try {
      String query = Uri.parse(normalizeFeedUrl(raw)).getQueryParameter("q");
      return query == null ? "" : query.trim();
    } catch (Exception ignored) {
      return "";
    }
  }

  private void updateTopSearchButton() {
    if (topSearchButton == null) return;
    String query = currentFeedQuery();
    topSearchButton.setContentDescription(query.length() > 0 ? "当前搜索 " + query : "搜索短视频");
  }

  private View authorAvatarButton(ShortVideoItem item) {
    FrameLayout button = new FrameLayout(this);
    button.setClickable(true);
    button.setFocusable(true);
    button.setContentDescription(item.author.length() > 0 ? "查看作者 " + item.author : "查看作者");
    button.setOnClickListener(view -> showAuthorPanel(item));
    button.setClipChildren(false);
    button.setClipToPadding(false);
    button.setLayoutParams(new LinearLayout.LayoutParams(dp(56), dp(56)));

    TextView fallback = new TextView(this);
    fallback.setText(initials(item.author));
    fallback.setTextColor(Color.WHITE);
    fallback.setTextSize(15);
    fallback.setTypeface(Typeface.DEFAULT_BOLD);
    fallback.setGravity(Gravity.CENTER);
    fallback.setBackground(circleDrawable(0xFF22242D));
    setCircleClip(fallback);
    FrameLayout.LayoutParams avatarParams = new FrameLayout.LayoutParams(dp(44), dp(44), Gravity.CENTER);
    button.addView(fallback, avatarParams);

    if (item.authorAvatarUrl.length() > 0) {
      ImageView avatar = new ImageView(this);
      avatar.setScaleType(ImageView.ScaleType.CENTER_CROP);
      avatar.setBackground(circleDrawable(0xFF22242D));
      setCircleClip(avatar);
      button.addView(avatar, avatarParams);
      loadImageInto(avatar, item.authorAvatarUrl, item.authorSecUid.length() > 0 ? "avatar:" + item.authorSecUid : item.authorAvatarUrl);
    }
    return button;
  }

  private View metric(int iconResource, long value, boolean active, String label, @Nullable View.OnClickListener listener) {
    return metric(iconResource, value, active, label, listener, 0xFFFF4D6D);
  }

  private View metric(int iconResource, long value, boolean active, String label, @Nullable View.OnClickListener listener, int activeColor) {
    LinearLayout view = new LinearLayout(this);
    view.setOrientation(LinearLayout.VERTICAL);
    view.setGravity(Gravity.CENTER);
    view.setPadding(0, dp(5), 0, dp(5));
    view.setMinimumWidth(dp(56));
    view.setMinimumHeight(dp(58));

    ImageView icon = new ImageView(this);
    icon.setImageResource(iconResource);
    icon.setImageTintList(ColorStateList.valueOf(active ? activeColor : Color.WHITE));
    icon.setBackgroundColor(Color.TRANSPARENT);
    icon.setPadding(dp(2), dp(2), dp(2), dp(2));
    icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    view.addView(icon, new LinearLayout.LayoutParams(dp(34), dp(34)));

    TextView count = new TextView(this);
    count.setText(compact(value));
    count.setTextColor(Color.WHITE);
    count.setTextSize(12);
    count.setGravity(Gravity.CENTER);
    count.setTypeface(Typeface.DEFAULT_BOLD);
    count.setShadowLayer(6, 0, 2, 0xAA000000);
    count.setIncludeFontPadding(false);
    LinearLayout.LayoutParams countParams = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(18)
    );
    countParams.topMargin = dp(1);
    view.addView(count, countParams);

    if (listener != null) {
      view.setClickable(true);
      view.setFocusable(true);
      view.setContentDescription((label == null || label.length() == 0 ? "短视频指标" : label)
        + " " + compact(value) + (active ? "，已选择" : ""));
      view.setOnClickListener(listener);
      view.setOnTouchListener((target, event) -> {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
          clearPendingStageTap();
          target.setPressed(true);
          target.setAlpha(0.7f);
          setParentInterceptDisallowed(target, true);
          return true;
        }
        if (action == MotionEvent.ACTION_UP) {
          target.setPressed(false);
          target.setAlpha(1f);
          setParentInterceptDisallowed(target, false);
          target.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
          target.performClick();
          return true;
        }
        if (action == MotionEvent.ACTION_CANCEL) {
          target.setPressed(false);
          target.setAlpha(1f);
          setParentInterceptDisallowed(target, false);
          return true;
        }
        return true;
      });
    }
    return view;
  }

  private View railAction(int iconResource, String label, View.OnClickListener listener) {
    LinearLayout view = new LinearLayout(this);
    view.setOrientation(LinearLayout.VERTICAL);
    view.setGravity(Gravity.CENTER);
    view.setPadding(0, dp(3), 0, dp(3));
    view.setMinimumWidth(dp(56));
    view.setMinimumHeight(dp(52));
    view.setClickable(true);
    view.setFocusable(true);
    view.setContentDescription(label);

    ImageView icon = new ImageView(this);
    icon.setImageResource(iconResource);
    icon.setImageTintList(ColorStateList.valueOf(Color.WHITE));
    icon.setBackgroundColor(Color.TRANSPARENT);
    icon.setPadding(dp(6), dp(6), dp(6), dp(6));
    icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
    view.addView(icon, new LinearLayout.LayoutParams(dp(32), dp(32)));

    TextView text = new TextView(this);
    text.setText(label);
    text.setTextColor(Color.WHITE);
    text.setTextSize(11);
    text.setGravity(Gravity.CENTER);
    text.setTypeface(Typeface.DEFAULT_BOLD);
    text.setShadowLayer(6, 0, 2, 0xAA000000);
    text.setIncludeFontPadding(false);
    LinearLayout.LayoutParams textParams = new LinearLayout.LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      dp(18)
    );
    textParams.topMargin = dp(1);
    view.addView(text, textParams);

    view.setOnClickListener(listener);
    view.setOnTouchListener((target, event) -> {
      int action = event.getActionMasked();
      if (action == MotionEvent.ACTION_DOWN) {
        clearPendingStageTap();
        target.setPressed(true);
        target.setAlpha(0.7f);
        setParentInterceptDisallowed(target, true);
        return true;
      }
      if (action == MotionEvent.ACTION_UP) {
        target.setPressed(false);
        target.setAlpha(1f);
        setParentInterceptDisallowed(target, false);
        target.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
        target.performClick();
        return true;
      }
      if (action == MotionEvent.ACTION_CANCEL) {
        target.setPressed(false);
        target.setAlpha(1f);
        setParentInterceptDisallowed(target, false);
        return true;
      }
      return true;
    });
    return view;
  }

  private void openOriginalVideo(ShortVideoItem item) {
    String url = NativeShortVideoLinks.originalUrl(item);
    if (url.length() == 0) {
      showTransientStatus("没有原始链接");
      return;
    }
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
    } catch (Exception error) {
      showTransientStatus("无法打开原始链接");
    }
  }

  private void shareVideo(ShortVideoItem item) {
    String url = NativeShortVideoLinks.shareUrl(item);
    if (url.length() == 0) {
      showTransientStatus("没有可分享的链接");
      return;
    }
    String title = item.title.length() > 0 ? item.title : "短视频";
    Intent intent = new Intent(Intent.ACTION_SEND);
    intent.setType("text/plain");
    intent.putExtra(Intent.EXTRA_TITLE, title);
    intent.putExtra(Intent.EXTRA_SUBJECT, title);
    intent.putExtra(Intent.EXTRA_TEXT, title + "\n" + url);
    try {
      startActivity(Intent.createChooser(intent, "分享短视频"));
    } catch (Exception error) {
      showTransientStatus("无法打开分享面板");
    }
  }

  private void bindCaption(ShortVideoHolder holder, ShortVideoItem item) {
    String author = item.author.length() > 0 ? item.author : "未知作者";
    String title = item.title.length() > 0 ? item.title : "未命名视频";
    holder.captionAuthor.setText("@" + author);
    holder.captionAuthor.setContentDescription("查看作者 " + author);
    holder.captionAuthor.setOnClickListener(view -> showAuthorPanel(item));
    holder.captionTitle.setText(title);
    holder.captionTitle.setContentDescription("视频说明");
    holder.captionTitle.setOnClickListener(view -> toggleCaptionExpanded(holder));
    holder.captionToggle.setOnClickListener(view -> toggleCaptionExpanded(holder));
    setCaptionExpanded(holder, false, false);
    holder.captionTitle.post(() -> updateCaptionExpansionAvailability(holder));
  }

  private void toggleCaptionExpanded(ShortVideoHolder holder) {
    if (holder == null || !holder.captionCanExpand) return;
    holder.caption.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP);
    setCaptionExpanded(holder, !holder.captionExpanded, true);
  }

  private void setCaptionExpanded(ShortVideoHolder holder, boolean expanded, boolean announce) {
    if (holder == null) return;
    holder.captionExpanded = expanded;
    holder.captionTitle.setMaxLines(expanded ? 8 : 2);
    holder.captionTitle.setEllipsize(expanded ? null : TextUtils.TruncateAt.END);
    holder.captionToggle.setText(expanded ? "收起" : "展开");
    holder.captionToggle.setContentDescription(expanded ? "收起视频说明" : "展开视频说明");
    holder.captionToggle.setVisibility(holder.captionCanExpand ? View.VISIBLE : View.GONE);
    holder.captionTitle.setContentDescription(holder.captionCanExpand
      ? (expanded ? "视频说明，点按收起" : "视频说明，点按展开")
      : "视频说明");
    if (announce) holder.caption.announceForAccessibility(expanded ? "已展开视频说明" : "已收起视频说明");
  }

  private void updateCaptionExpansionAvailability(ShortVideoHolder holder) {
    if (holder == null || holder.index < 0 || attachedHolders.get(holder.index) != holder) return;
    boolean needsExpansion = false;
    Layout layout = holder.captionTitle.getLayout();
    if (layout != null && layout.getLineCount() > 0) {
      int lastLine = layout.getLineCount() - 1;
      needsExpansion = needsExpansion || layout.getEllipsisCount(lastLine) > 0;
    }
    holder.captionCanExpand = needsExpansion;
    setCaptionExpanded(holder, false, false);
  }

  private final class ShortVideoAdapter extends RecyclerView.Adapter<ShortVideoHolder> {
    @NonNull
    @Override
    public ShortVideoHolder onCreateViewHolder(@NonNull ViewGroup parent, int viewType) {
      return NativeShortVideoPageView.create(
        parent,
        getLayoutInflater(),
        activeVideoResizeMode(),
        NativeShortVideoActivity.this::seekActivePlayerFromTouch
      );
    }

    @Override
    public void onBindViewHolder(@NonNull ShortVideoHolder holder, int position) {
      if (standby.owns(holder)) standby.clear();
      holder.galleryVideo.setKeepContentOnPlayerReset(false);
      if (gallerySearchAdvancePause != null && gallerySearchAdvancePause.holder.get() == holder) gallerySearchAdvancePause = null;
      if (holder.index != position) {
        attachedHolders.remove(holder.index, holder);
        playerViews.remove(holder.index, holder.galleryVideo);
      }
      holder.index = position;
      holder.touchActive = false;
      holder.horizontalGesture = false;
      holder.verticalGesture = false;
      holder.longPressTriggered = false;
      ShortVideoItem item = videos.get(position);
      holder.itemView.setContentDescription((item.isGallery() ? "图文作品" : "短视频") + "，作者 "
        + (item.author.length() > 0 ? item.author : "未知作者")
        + "，" + shortTitle(item.title)
        + (item.isGallery() ? "。左右滑查看图片或视频，上下滑切换作品" : "。点按播放或暂停，使用右侧按钮互动，上下滑切换"));
      holder.itemView.setOnClickListener(view -> handleStageTap(holder.index));
      holder.itemView.setOnTouchListener((view, event) -> handleStageTouch(holder, view, event));
      holder.itemView.setOnLongClickListener(null);
      holder.stage.setOnClickListener(view -> handleStageTap(holder.index));
      holder.stage.setOnTouchListener((view, event) -> handleStageTouch(holder, view, event));
      holder.stage.setOnLongClickListener(null);
      holder.cover.setOnClickListener(view -> handleStageTap(holder.index));
      holder.cover.setOnTouchListener((view, event) -> handleStageTouch(holder, view, event));
      holder.cover.setOnLongClickListener(null);
      holder.gestureLayer.setOnTouchListener((view, event) -> handleGestureLayerTouch(holder, view, event));
      bindCaption(holder, item);
      holder.rail.setOnLongClickListener(null);
      bindRail(holder, item);
      holder.cover.animate().cancel();
      holder.cover.setAlpha(1f);
      holder.cover.setTranslationX(0f);
      holder.cover.setTag(null);
      holder.cover.setImageDrawable(null);
      holder.cover.setVisibility(View.VISIBLE);
      holder.videoBackdrop.setImageDrawable(null);
      holder.videoBackdrop.setVisibility(View.GONE);
      if (item.isGallery()) {
        playerViews.remove(position, holder.galleryVideo);
        if (gallerySegmentView != holder.galleryVideo) holder.galleryVideo.setPlayer(null);
        holder.galleryVideo.setVisibility(View.GONE);
      }
      resetGalleryZoom(holder, true);
      resetGalleryDrag(holder, true);
      holder.galleryIndex = Math.max(0, galleryPositions.getOrDefault(item.id, 0));
      holder.galleryProgress.removeAllViews();
      holder.galleryProgress.setVisibility(View.GONE);
      holder.galleryCounter.setVisibility(View.GONE);
      resetHolderProgress(holder);
      resetLikeBurst(holder);
      holder.playIndicator.setVisibility(View.GONE);
      attachedHolders.put(position, holder);
      if (item.isGallery()) {
        bindGallery(holder, item, holder.galleryIndex, 0);
      } else if (Math.abs(position - pager.getCurrentItem()) > 1 && !playerCache.containsKey(position)) {
        // A one-pixel drag makes ViewPager2 lay out a second, fully offscreen
        // neighbor. Defer its surface and cover until it becomes adjacent.
        holder.galleryVideo.setPlayer(null);
        holder.galleryVideo.setVisibility(View.GONE);
        playerViews.remove(position, holder.galleryVideo);
      } else {
        holder.cover.setScaleType(ImageView.ScaleType.CENTER_CROP);
        ensurePlayerViewAt(position);
        if (framePrefetchEnabled || item.coverUrl.length() > 0) bindFrame(position);
        else applyCachedFrame(holder, item);
      }
      applyControlsVisibility(holder);
      flushSelectedPlaybackRequest();
    }

    @Override
    public void onViewRecycled(@NonNull ShortVideoHolder holder) {
      if (standby.owns(holder)) standby.clear();
      if (gallerySearchAdvancePause != null && gallerySearchAdvancePause.holder.get() == holder) gallerySearchAdvancePause = null;
      if (gallerySegmentView == holder.galleryVideo) stopGallerySegmentPlayback(holder, true);
      attachedHolders.remove(holder.index, holder);
      if (playerViews.remove(holder.index, holder.galleryVideo)) holder.galleryVideo.setPlayer(null);
      cancelStageLongPress(holder);
      hideSeekPreview(holder, false);
      holder.touchActive = false;
      holder.horizontalGesture = false;
      holder.verticalGesture = false;
      holder.longPressTriggered = false;
      holder.captionExpanded = false;
      holder.captionCanExpand = false;
      holder.cover.animate().cancel();
      holder.cover.setTag(null);
      holder.cover.setTranslationX(0f);
      holder.videoBackdrop.setImageDrawable(null);
      holder.videoBackdrop.setVisibility(View.GONE);
      resetGalleryZoom(holder, true);
      resetGalleryDrag(holder, true);
      holder.galleryProgress.removeAllViews();
      holder.galleryProgress.setVisibility(View.GONE);
      holder.galleryCounter.setVisibility(View.GONE);
      holder.playIndicator.animate().cancel();
      holder.playIndicator.setVisibility(View.GONE);
      resetLikeBurst(holder);
      super.onViewRecycled(holder);
    }

    @Override
    public int getItemCount() {
      return videos.size();
    }

  }

}
