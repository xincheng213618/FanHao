import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Exercise the real paused player, cache-miss gate and Activity's handoff.
// Only Android views, the UI queue, the media pipeline and cache are doubles.
const dir = fileURLToPath(new URL("../android-client/android/app/src/main/java/local/fanhao/library/", import.meta.url));
const standby = fs.readFileSync(path.join(dir, "NativeShortVideoStandby.java"), "utf8")
  .replace(/^import android.*$/gm, "").replace("@UnstableApi", "").replaceAll("@NonNull ", "");
const activity = fs.readFileSync(path.join(dir, "NativeShortVideoActivity.java"), "utf8");
function method(signature) {
  const start = activity.indexOf("  private " + signature + "(");
  const end = activity.indexOf("\n  }", start);
  assert(start >= 0 && end > start, signature);
  return activity.slice(start, end + 4);
}

const harness = `package local.fanhao.library;
import java.util.*;
import java.util.concurrent.*;
import java.io.*;

public class StandbyHarness {
  final Handler main = new Handler();
  final NativeShortVideoPlaybackFallback playbackFallback = new NativeShortVideoPlaybackFallback();
  int created, currentIndex = 1, feedDirection = 1, dragDestination = -1, videoPrefetchIndex = 2;
  int sizeIndex = -1; boolean statusHidden;
  final NativeShortVideoStandby standby = new NativeShortVideoStandby(main, () -> {created++;return new ExoPlayer();}, playbackFallback);
  final Map<Integer, ExoPlayer> playerCache = new HashMap<>();
  final Map<Integer, ShortVideoHolder> attachedHolders = new HashMap<>();
  final Set<Integer> failedPlayerIndexes = new HashSet<>();
  final List<ShortVideoItem> videos = new ArrayList<>();
  final ViewPager2 pager = new ViewPager2();
  final VideoCacheResource videoCacheLifecycle = new VideoCacheResource();
  final VideoCacheResource videoPlaybackDataSourceFactory = videoCacheLifecycle;
  boolean allowStandby = true, visible = true, destroying;
  Object playbackToolbarOverlay;
  String videoPrefetchOwner = "next", cachedPrefixOwner = "";
  ExoPlayer activePlayer = new ExoPlayer();

  StandbyHarness() {
    for (int i=0;i<5;i++) {videos.add(new ShortVideoItem());attachedHolders.put(i,new ShortVideoHolder(i));}
    playerCache.put(1,activePlayer);
    attachedHolders.get(1).galleryVideo.setPlayer(activePlayer);
    attachedHolders.get(1).cover.setVisibility(View.GONE);
    playbackFallback.mediaUri(activePlayer, videos.get(1));
  }
  boolean playbackPageVisible(){return visible&&!destroying;}
  void ensurePlayerViewAt(int index){}
  void rememberDecodedVideoSize(int index,int width,int height){sizeIndex=index;}
  void hideStatus(){statusHidden=true;}
  ${method("int playerIndex")}
  ${method("void onVideoPrefixReady")}
  ${method("void prepareStandby")}
  ${method("void releaseVideoAfterSwipe")}
  ${method("ExoPlayer takeStandby")}
  ${method("void pauseInactivePlayers")}

  static void check(boolean value,String name){if(!value)throw new AssertionError(name);}
  static FutureTask<Boolean> network(ExoPlayer p)throws Exception{
    Resolver gate = p.source.gate();
    CountDownLatch started = new CountDownLatch(1);
    FutureTask<Boolean> task = new FutureTask<>(()->{
      started.countDown();
      try { return gate.resolve(new Object())!=null; }
      catch(InterruptedIOException discarded) { return false; }
    });
    Thread worker = new Thread(task);worker.setDaemon(true);worker.start();
    check(started.await(2,TimeUnit.SECONDS),"media loader started");
    try {task.get(40,TimeUnit.MILLISECONDS);throw new AssertionError("network opened before selection");}
    catch(TimeoutException expected) {}
    return task;
  }

  void handoff()throws Exception{
    ExoPlayer old=activePlayer;
    ShortVideoHolder incoming=attachedHolders.get(2),outgoing=attachedHolders.get(1);
    onVideoPrefixReady("stale");prepareStandby(2);prepareStandby(4);
    check(created==0,"no warm loader without the correct committed range and adjacent page");
    onVideoPrefixReady("next");
    ExoPlayer p=incoming.galleryVideo.getPlayer();
    prepareStandby(2);
    check(created==1&&p.prepared==1&&!p.requested&&p.volume==0&&p!=old,"one paused muted neighbor, no restart");
    check(old.requested&&old.volume==1&&playerIndex(p)<0,"no active ownership or audio change during preparation");
    check(incoming.cover.visibility==View.VISIBLE,"poster until first frame");
    FutureTask<Boolean> waiting=network(p);
    p.listener.onRenderedFirstFrame();
    check(incoming.cover.visibility==View.GONE&&outgoing.cover.visibility==View.GONE,"two real frames while dragging");
    currentIndex=pager.index=2;
    activePlayer=takeStandby(2,videos.get(2));
    check(activePlayer==p&&playerIndex(p)==2&&playerIndex(old)<0&&playerCache.size()==1,"only incoming mapped");
    check(sizeIndex==2&&statusHidden,"restore ready status without waiting for a second first-frame callback");
    check(p.prepared==1&&p.listener==null&&incoming.cover.visibility==View.GONE,"no media reset or poster flash");
    check(waiting.get(1,TimeUnit.SECONDS),"cache misses proceed after promotion");
    check(!old.requested&&old.volume==0&&outgoing.galleryVideo.player==old&&!old.released,"outgoing frame parked without audio");
    p.requested=true;p.volume=1;
    videoPrefetchOwner="third";videoPrefetchIndex=3;cachedPrefixOwner="";
    onVideoPrefixReady("third");
    check(outgoing.galleryVideo.player==null&&outgoing.galleryVideo.keep&&outgoing.cover.visibility==View.GONE,"retain prior surface while rebinding");
    check(created==1&&attachedHolders.get(3).galleryVideo.player==old,"reuse parked player instead of a third decoder");
    standby.clear();standby.clear();
    check(old.released&&!p.released&&p.requested&&p.volume==1,"clearing speculative work leaves playback intact");
  }
  void reverse()throws Exception{
    onVideoPrefixReady("next");
    ExoPlayer p=attachedHolders.get(2).galleryVideo.player;
    FutureTask<Boolean> abandoned=network(p);
    Player.Listener prior=p.listener;
    prior.onPlayerError(new PlaybackException());
    prepareStandby(0);
    check(!abandoned.get(1,TimeUnit.SECONDS),"replaced loader discarded on reversal");
    main.drain();prior.onRenderedFirstFrame();
    check(p==attachedHolders.get(0).galleryVideo.player&&!p.released&&created==1,"old error cannot disable a new owner");
    check(attachedHolders.get(2).cover.visibility==View.VISIBLE,"stale frame cannot hide another page's poster");
    FutureTask<Boolean> current=network(p);
    standby.clear();
    check(!current.get(1,TimeUnit.SECONDS)&&p.released,"background cancellation unblocks and releases");
  }
  void invalid(String mode) {
    onVideoPrefixReady("next");
    ShortVideoHolder holder=attachedHolders.get(2);ExoPlayer p=holder.galleryVideo.player;
    switch(mode){
      case "holder" -> attachedHolders.put(2,new ShortVideoHolder(2));
      case "index" -> holder.index=4;
      case "error" -> p.error=new PlaybackException();
      case "media" -> p.current=new MediaItem();
      case "binding" -> playbackFallback.release(p);
      case "item" -> videos.set(2,new ShortVideoItem());
      case "output" -> holder.galleryVideo.setPlayer(activePlayer);
    }
    check(takeStandby(2,videos.get(2))==null&&p.released&&!activePlayer.released&&activePlayer.requested,"quiet fallback on "+mode);
    if (mode.equals("output")) check(holder.galleryVideo.player==activePlayer,"never detach a different output");
  }
  void eligibility(){
    ShortVideoHolder target=attachedHolders.get(2);
    allowStandby=false;onVideoPrefixReady("next");allowStandby=true;
    visible=false;prepareStandby(2);visible=true;
    failedPlayerIndexes.add(2);prepareStandby(2);failedPlayerIndexes.clear();
    target.itemView.attached=false;prepareStandby(2);target.itemView.attached=true;
    activePlayer.state=2;prepareStandby(2);activePlayer.state=Player.STATE_READY;
    pager.state=ViewPager2.SCROLL_STATE_DRAGGING;
    videos.get(2).gallery=true;prepareStandby(2);videos.get(2).gallery=false;
    check(created==0,"memory, visibility, holder, active playback and gallery guards");
    videos.get(1).gallery=true;activePlayer=null;playerCache.clear();
    dragDestination=2;onVideoPrefixReady("next");
    check(created==1&&target.galleryVideo.player!=null,"offer a video while swiping away from a still gallery");
    ExoPlayer p=target.galleryVideo.player;
    p.listener.onPlayerError(new PlaybackException());main.drain();
    check(p.released&&target.cover.visibility==View.VISIBLE&&failedPlayerIndexes.isEmpty(),"decoder failure is local to preparation");
    prepareStandby(2);check(created==1,"a failed source cannot spin");
    prepareStandby(0);check(created==2,"an invalid source does not penalize unrelated pages");
    PlaybackException unsupported=new PlaybackException();
    unsupported.errorCode=PlaybackException.ERROR_CODE_DECODER_INIT_FAILED;
    attachedHolders.get(0).galleryVideo.player.listener.onPlayerError(unsupported);main.drain();
    prepareStandby(2);check(created==2,"device cannot run a second decoder");
  }
  void settling(){
    pager.state=ViewPager2.SCROLL_STATE_SETTLING;
    videoPrefetchIndex=0;
    onVideoPrefixReady("next");
    check(created==0,"never restart a still-visible outgoing item at the edge");
    videoPrefetchIndex=2;
    onVideoPrefixReady("next");
    check(created==1,"begin preparing before IDLE on continuous flicks");
    ExoPlayer old = new ExoPlayer();
    releaseVideoAfterSwipe(old);
    check(!old.requested&&old.stopped&&old.volume==0&&!old.released,"stop detached output immediately, defer blocking release");
    main.drain();
    check(old.released,"retire after scroll");
    ExoPlayer pending = new ExoPlayer();
    releaseVideoAfterSwipe(pending);standby.clear();
    check(pending.released&&main.isEmpty(),"lifecycle cleanup drains pending release and removes callback");
    pager.state=ViewPager2.SCROLL_STATE_IDLE;
    ExoPlayer instant = new ExoPlayer();
    releaseVideoAfterSwipe(instant);
    check(instant.released&&main.isEmpty(),"never defer ordinary cleanup");
    ExoPlayer parked = new ExoPlayer();
    attachedHolders.get(0).galleryVideo.setPlayer(parked);
    standby.park(0,videos.get(0),attachedHolders.get(0),parked);
    check(takeStandby(2,videos.get(2))==null&&parked.stopped&&!parked.released,"cold flick starts before old decoder disposal");
    main.drain();check(parked.released,"parked decoder released exactly once");
  }
  public static void main(String[] args)throws Exception{
    new StandbyHarness().handoff();
    new StandbyHarness().reverse();
    new StandbyHarness().eligibility();
    new StandbyHarness().settling();
    for(String mode:List.of("item","holder","index","media","binding","error","output"))new StandbyHarness().invalid(mode);
    System.out.println("native-short-video-standby: promotion, reuse, network, cancellation, gallery, eligibility and stale owners passed");
  }
}

class Handler extends ArrayDeque<Runnable>{
  void post(Runnable r){add(r);}
  void postDelayed(Runnable r,long delay){add(r);}
  void removeCallbacks(Runnable r){remove(r);}
  void drain(){while(!isEmpty())remove().run();}
}
class View {
  static final int VISIBLE=0,GONE=8;
  int visibility;boolean attached=true,keep;ExoPlayer player;
  boolean isAttachedToWindow(){return attached;}
  void setVisibility(int value){visibility=value;}
  void setKeepContentOnPlayerReset(boolean value){keep=value;}
  void setPlayer(ExoPlayer value){player=value;}
  ExoPlayer getPlayer(){return player;}
}
class ViewPager2 {
  static final int SCROLL_STATE_IDLE=0,SCROLL_STATE_DRAGGING=1,SCROLL_STATE_SETTLING=2;
  int index=1,state;
  int getScrollState(){return state;}
  int getCurrentItem(){return index;}
}
class ShortVideoItem {String streamUrl="fixture";boolean gallery;boolean isGallery(){return gallery;}}
class ShortVideoHolder {
  int index;
  final View itemView=new View(),cover=new View(),galleryVideo=new View();
  ShortVideoHolder(int i){index=i;}
}
class NativeShortVideoPlaybackFallback {
  final Map<ExoPlayer,ShortVideoItem> bound=new HashMap<>();
  String mediaUri(ExoPlayer p,ShortVideoItem i){bound.put(p,i);return i.streamUrl;}
  boolean isBoundToItem(ExoPlayer p,ShortVideoItem i){return bound.get(p)==i;}
  void release(ExoPlayer p){bound.remove(p);}
  void releasePlayerResources(ExoPlayer p){
    if(p.released)throw new AssertionError("double release");
    release(p);p.released=true;
  }
}
class Player {
  static final int STATE_READY=3;
  interface Listener {void onRenderedFirstFrame();void onPlayerError(PlaybackException error);}
}
class ExoPlayer {
  boolean requested=true,released,stopped;float volume=1;int prepared,state=Player.STATE_READY;
  Player.Listener listener;MediaItem current;Source source;PlaybackException error;
  int getPlaybackState(){return state;}
  VideoSize getVideoSize(){return new VideoSize();}
  MediaItem getCurrentMediaItem(){return current;}
  PlaybackException getPlayerError(){return error;}
  void setPlayWhenReady(boolean b){requested=b;}
  void pause(){requested=false;}
  void stop(){stopped=true;}
  void setVolume(float v){volume=v;}
  void setMediaSource(Source s){source=s;current=s.item();}
  void prepare(){if(requested||volume!=0||released)throw new AssertionError("unexpected autoplay");prepared++;}
  void addListener(Player.Listener l){if(listener!=null)throw new AssertionError("leaked listener");listener=l;}
  void removeListener(Player.Listener l){if(listener!=l)throw new AssertionError("wrong listener");listener=null;}
}
class PlaybackException {static final int ERROR_CODE_DECODER_INIT_FAILED=4001;int errorCode;String getErrorCodeName(){return "speculative";}}
class VideoSize {int width=720,height=1600;}
class MediaItem {static MediaItem fromUri(String s){return new MediaItem();}}
class SimpleCache {}
class VideoCacheResource {
  final SimpleCache cache=new SimpleCache();
  VideoCacheResource ready(){return this;}
  DataSource.Factory upstream(){return new DataSource.Factory();}
}
class DataSource {static class Factory {}}
interface Resolver {Object resolve(Object request)throws IOException;}
class ResolvingDataSource {
  static class Factory extends DataSource.Factory {
    final Resolver gate;
    Factory(DataSource.Factory network,Resolver gate){this.gate=gate;}
  }
}
class CacheDataSource {
  static final int FLAG_IGNORE_CACHE_ON_ERROR=2;
  static class Factory {
    Resolver gate;
    Factory setCache(SimpleCache cache){return this;}
    Factory setFlags(int flags){return this;}
    Factory setUpstreamDataSourceFactory(ResolvingDataSource.Factory source){gate=source.gate;return this;}
  }
}
record Source(MediaItem item,Resolver gate){}
class DefaultMediaSourceFactory {
  final CacheDataSource.Factory source;
  DefaultMediaSourceFactory(CacheDataSource.Factory source){this.source=source;}
  Source createMediaSource(MediaItem item){return new Source(item,source.gate);}
}
class Log {static void i(String a,String b){}static void w(String a,String b){}}
`;

function run(name, args, env = process.env) {
  const result = spawnSync(name, args, { encoding: "utf8", timeout: 30000, env });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
const bin = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", name) : name;
const base = fs.realpathSync(os.tmpdir());
const folder = fs.mkdtempSync(path.join(base, "fanhao-native-standby-"));
try {
  const source = path.join(folder, "NativeShortVideoStandby.java");
  const probe = path.join(folder, "StandbyHarness.java");
  fs.writeFileSync(source, standby);
  fs.writeFileSync(probe, harness);
  run(bin("javac"), ["-encoding", "UTF-8", "-d", folder, source, probe]);
  process.stdout.write(run(bin("java"), ["-cp", folder, "local.fanhao.library.StandbyHarness"]));
} finally {
  const target = fs.realpathSync(folder);
  assert.equal(target, folder);
  assert.equal(path.dirname(target), base);
  assert(path.basename(target).startsWith("fanhao-native-standby-"));
  if (process.platform === "win32") {
    run("powershell.exe", ["-NoProfile", "-Command", "Remove-Item -LiteralPath $env:FANHAO_STANDBY_FIXTURE -Recurse -Force -ErrorAction Stop"],
      { ...process.env, FANHAO_STANDBY_FIXTURE: target });
  } else fs.rmSync(target, { recursive: true });
}
