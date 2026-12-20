package local.fanhao.library;

import android.os.Handler;
import android.util.Log;
import android.view.View;
import androidx.annotation.NonNull;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.ResolvingDataSource;
import androidx.media3.datasource.cache.CacheDataSource;
import androidx.media3.datasource.cache.SimpleCache;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import java.io.InterruptedIOException;
import java.util.concurrent.CountDownLatch;
import java.util.function.Supplier;

/**
 * One extra, paused output. A page which is still sliding out keeps its last
 * frame until the pager settles. That same player can then prepare the neighbor.
 * The activity only puts the player in its live playback map after take().
 */
@UnstableApi
final class NativeShortVideoStandby {
  private static final String TAG = "NativeShortVideo";
  private final Handler main;
  private final Supplier<ExoPlayer> createPlayer;
  private final NativeShortVideoPlaybackFallback fallback;
  private Entry slot;
  private ExoPlayer stopped;
  private final Runnable finishRelease = this::releaseStopped;
  private ShortVideoItem rejected;
  private boolean disabled;

  NativeShortVideoStandby(Handler main, Supplier<ExoPlayer> createPlayer, NativeShortVideoPlaybackFallback fallback) {
    this.main = main;
    this.createPlayer = createPlayer;
    this.fallback = fallback;
  }

  // Preparation may consume bytes already in the shared cache. A cache miss
  // must not start a second download, hold up the UI, or exceed the prefetch
  // budget. Media3's loader thread waits here only until selection or disposal.
  static final class NetworkGate {
    private final CountDownLatch decided = new CountDownLatch(1);
    private boolean selected;

    void select() { selected = true; decided.countDown(); }
    void cancel() { decided.countDown(); }

    void awaitSelection() throws InterruptedIOException {
      try {
        decided.await();
      } catch (InterruptedException interrupted) {
        Thread.currentThread().interrupt();
        throw new InterruptedIOException("Standby loading interrupted");
      }
      if (!selected) throw new InterruptedIOException("Standby discarded");
    }
  }

  private final class Entry implements Player.Listener {
    final int index;
    final ShortVideoItem item;
    final ShortVideoHolder holder;
    final ExoPlayer player;
    final NetworkGate gate;
    MediaItem media;
    boolean rendered;

    Entry(int index, ShortVideoItem item, ShortVideoHolder holder, ExoPlayer player, NetworkGate gate) {
      this.index = index;
      this.item = item;
      this.holder = holder;
      this.player = player;
      this.gate = gate;
    }

    boolean ownsOutput() {
      return slot == this && holder.index == index && holder.galleryVideo.getPlayer() == player;
    }

    @Override public void onRenderedFirstFrame() {
      if (!ownsOutput() || player.getCurrentMediaItem() != media || !fallback.isBoundToItem(player, item)) return;
      rendered = true;
      holder.cover.setVisibility(View.GONE);
      Log.i(TAG, "standby frame " + index);
    }

    @Override public void onPlayerError(@NonNull PlaybackException error) {
      // A speculative decoder failure must never spend a foreground retry,
      // report an unsupported source or hide the current work's status.
      main.post(() -> {
        if (slot != this) return;
        if (error.errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED) {
          disable(error.getErrorCodeName());
        } else {
          // An unreadable file must not disable warming the rest of the feed.
          rejected = item;
          clear();
        }
      });
    }
  }

  boolean owns(ShortVideoHolder holder) { return slot != null && slot.holder == holder; }

  ExoPlayer playerFor(int index, ShortVideoItem item, ShortVideoHolder holder) {
    return slot != null && slot.index == index && slot.item == item && slot.holder == holder ? slot.player : null;
  }

  void prepare(int index, ShortVideoItem item, ShortVideoHolder holder, SimpleCache cache, DataSource.Factory network) {
    if (disabled || rejected == item || holder.index != index || item.isGallery()) return;
    if (playerFor(index, item, holder) != null && slot.gate != null && slot.ownsOutput()) return;
    rejected = null;
    ExoPlayer player = detach(true);
    try {
      if (player == null) player = createPlayer.get();
      NetworkGate gate = new NetworkGate();
      Entry warming = new Entry(index, item, holder, player, gate);
      slot = warming;
      player.setPlayWhenReady(false);
      player.setVolume(0f);
      MediaItem media = MediaItem.fromUri(fallback.mediaUri(player, item));
      CacheDataSource.Factory local = new CacheDataSource.Factory().setCache(cache)
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        .setUpstreamDataSourceFactory(new ResolvingDataSource.Factory(network, request -> {
          gate.awaitSelection();
          return request;
        }));
      player.setMediaSource(new DefaultMediaSourceFactory(local).createMediaSource(media));
      warming.media = player.getCurrentMediaItem();
      player.addListener(warming);
      holder.galleryVideo.setVisibility(View.VISIBLE);
      holder.galleryVideo.setPlayer(player);
      player.prepare();
    } catch (RuntimeException failure) {
      disable(failure.getClass().getSimpleName());
    }
  }

  ExoPlayer take(int index, ShortVideoItem item, ShortVideoHolder holder) {
    Entry entry = slot;
    if (entry == null) return null;
    if (entry.gate == null || entry.index != index) {
      // On a cold flick don't synchronously dispose the previous decoder
      // before the selected player's first read can even start.
      retire(detach(true));
      return null;
    }
    if (playerFor(index, item, holder) == null || !entry.ownsOutput()
      || entry.player.getCurrentMediaItem() != entry.media || !fallback.isBoundToItem(entry.player, item)
      || entry.player.getPlayerError() != null) {
      clear();
      return null;
    }
    slot = null;
    entry.player.removeListener(entry);
    entry.gate.select();
    // A paused player's first-frame callback is not repeated on play().
    if (entry.rendered) holder.cover.setVisibility(View.GONE);
    Log.i(TAG, "handoff " + index + " rendered=" + entry.rendered);
    return entry.player;
  }

  void park(int index, ShortVideoItem item, ShortVideoHolder holder, ExoPlayer player) {
    clear();
    player.pause();
    player.setVolume(0f);
    fallback.release(player);
    slot = new Entry(index, item, holder, player, null);
  }

  private ExoPlayer detach(boolean retainFrame) {
    Entry entry = slot;
    if (entry == null) return null;
    boolean owns = entry.ownsOutput();
    slot = null;
    if (entry.gate != null) {
      entry.gate.cancel();
      entry.player.removeListener(entry);
    }
    if (owns) {
      // Only the same bound page may keep its last surface buffer. Recycling
      // and explicit cancellation reset this before another work can use it.
      entry.holder.galleryVideo.setKeepContentOnPlayerReset(retainFrame);
      if (!retainFrame) entry.holder.cover.setVisibility(View.VISIBLE);
      entry.holder.galleryVideo.setPlayer(null);
    }
    return entry.player;
  }

  void clear() {
    releaseStopped();
    ExoPlayer player = detach(false);
    if (player != null) fallback.releasePlayerResources(player);
  }

  // For players we can't reuse, stop now but keep the blocking release off
  // the settling animation.
  // At most one stopped player can await disposal. clear() also drains it
  // before the Activity releases the shared cache.
  void retire(ExoPlayer player) {
    releaseStopped();
    fallback.release(player);
    player.pause();
    player.setVolume(0f);
    player.stop();
    stopped = player;
    main.postDelayed(finishRelease, 320);
  }

  private void releaseStopped() {
    if (stopped == null) return;
    main.removeCallbacks(finishRelease);
    ExoPlayer player = stopped;
    stopped = null;
    fallback.releasePlayerResources(player);
  }

  private void disable(String reason) {
    disabled = true;
    clear();
    Log.w(TAG, "standby disabled " + reason);
  }
}
