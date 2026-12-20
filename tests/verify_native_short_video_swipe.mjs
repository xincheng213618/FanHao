import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Compile the policy and the Activity's real listener, release and ownership
// checks. Only the Android view tree, input and message queue are doubles.
const source = fileURLToPath(new URL(
  "../android-client/android/app/src/main/java/local/fanhao/library/NativeShortVideoSwipe.java", import.meta.url
));
const activity = fs.readFileSync(path.join(path.dirname(source), "NativeShortVideoActivity.java"), "utf8");
function member(signature) {
  const start = activity.indexOf("  private " + signature);
  const end = activity.indexOf("\n  }", start);
  assert(start >= 0 && end > start, "Missing Activity member: " + signature);
  return activity.slice(start, end + 4);
}
const harness = `package local.fanhao.library;
import java.util.*;

public final class NativeSwipeHarness {
  ${member("void installPagerGestureCommitObserver(")}
  ${member("final class FeedSwipe ")}
  ${member("boolean playbackPageVisible(")}
  ${member("boolean isSelectedPlaybackItem(")}

  @interface NonNull {}
  record MotionEvent(int getActionMasked, int getPointerCount, float getX, float getY) {
    static final int ACTION_DOWN=0, ACTION_UP=1, ACTION_MOVE=2, ACTION_CANCEL=3, ACTION_POINTER_DOWN=5;
  }
  static class View {
    static final int OVER_SCROLL_NEVER=2;
    int top, height=1600;
    int getTop() { return top; }
    int getHeight() { return height; }
  }
  static class RecyclerView extends View {
    static final int TOUCH_SLOP_DEFAULT=0, SCROLL_STATE_DRAGGING=1;
    static class SimpleOnItemTouchListener {
      public boolean onInterceptTouchEvent(RecyclerView view, MotionEvent event) { return false; }
    }
    abstract static class OnFlingListener { abstract boolean onFling(int x, int y); }
    class LayoutManager { View findViewByPosition(int index) { return RecyclerView.this; } }
    int state=SCROLL_STATE_DRAGGING, fallback;
    SimpleOnItemTouchListener listener;
    OnFlingListener fling = new OnFlingListener() {
      public boolean onFling(int x, int y) { fallback++; return false; }
    };
    List<Runnable> queue = new ArrayList<>();
    List<Integer> scrolls = new ArrayList<>();
    void setScrollingTouchSlop(int value) {}
    void setOverScrollMode(int value) {}
    void addOnItemTouchListener(SimpleOnItemTouchListener value) { listener=value; }
    OnFlingListener getOnFlingListener() { return fling; }
    void setOnFlingListener(OnFlingListener value) { fling=value; }
    int getScrollState() { return state; }
    LayoutManager getLayoutManager() { return new LayoutManager(); }
    int getPaddingTop() { return 20; }
    void post(Runnable callback) { queue.add(callback); }
    void smoothScrollBy(int x, int y, Object curve, int ms) {
      if (x!=0 || Math.abs(y)>height || ms<140 || ms>280) throw new AssertionError("invalid settle");
      scrolls.add(y);
    }
  }
  final Object PAGE_SETTLE_INTERPOLATOR = new Object();
  final RecyclerView list = new RecyclerView();
  final NativeSwipeHarness pager = this;
  final float density=2f;
  static class ShortVideoItem {}
  final List<ShortVideoItem> videos = Arrays.asList(new ShortVideoItem(), new ShortVideoItem(), new ShortVideoItem());
  boolean enabled=true, activityResumed=true, destroying, openAuthorPanelOnStart, suppressPagerGestureCommit;
  Object authorOverlay, playbackToolbarOverlay;
  int dragDestination=-1;
  final List<Integer> warmed=new ArrayList<>();
  void prepareStandby(int index){warmed.add(index);}
  int index=1;
  NativeSwipeHarness getResources() { return this; }
  NativeSwipeHarness getDisplayMetrics() { return this; }
  View getChildAt(int i) { return list; }
  int getCurrentItem() { return index; }
  boolean isUserInputEnabled() { return enabled; }
  boolean isFinishing() { return false; }
  boolean commentsOpen() { return false; }
  boolean feedSearchOpen() { return false; }
  NativeSwipeHarness() { installPagerGestureCommitObserver(); }
  void event(int action, int fingers, int dx, int dy) {
    if (list.listener.onInterceptTouchEvent(list, new MotionEvent(action, fingers, dx, 800-dy)))
      throw new AssertionError("intercepted ViewPager input");
  }
  void drag(int pixels) {
    list.top = list.getPaddingTop() - pixels;
    event(MotionEvent.ACTION_DOWN,1,0,0);
    event(MotionEvent.ACTION_UP,1,0,pixels);
  }
  void drain(String name, Integer... expected) {
    for (Runnable callback : list.queue) callback.run();
    if (!list.scrolls.equals(Arrays.asList(expected))) throw new AssertionError(name+" scrolls "+list.scrolls);
  }
  static void verifyListener() {
    for (int sign : new int[] {1,-1}) {
      NativeSwipeHarness interrupted = new NativeSwipeHarness();
      interrupted.list.top=interrupted.list.getPaddingTop()+sign*180;
      interrupted.event(MotionEvent.ACTION_DOWN,1,0,0);
      interrupted.event(MotionEvent.ACTION_MOVE,1,0,sign*8);
      interrupted.event(MotionEvent.ACTION_MOVE,1,120,sign*32);
      interrupted.event(MotionEvent.ACTION_MOVE,1,0,sign*32);
      interrupted.event(MotionEvent.ACTION_MOVE,1,0,sign*52);
      interrupted.event(MotionEvent.ACTION_MOVE,1,0,-sign*52);
      interrupted.event(MotionEvent.ACTION_CANCEL,1,0,0);
      interrupted.event(MotionEvent.ACTION_MOVE,1,0,sign*52);
      if(!interrupted.warmed.equals(List.of(1+sign,1-sign)) || interrupted.dragDestination!=-1)
        throw new AssertionError("only warm for deliberate vertical moves, independent of prior settling offset");
      interrupted.drain("a move cannot select a page");
      NativeSwipeHarness fast = new NativeSwipeHarness();
      fast.drag(sign*72);
      if (!fast.list.fling.onFling(0, sign*2400) || fast.list.fallback!=0) throw new AssertionError("fling not consumed");
      fast.drain("fling plus post", sign*1528);
      NativeSwipeHarness slow = new NativeSwipeHarness();
      slow.drag(sign*128);
      slow.drain("slow release", sign*1472);
      NativeSwipeHarness edge = new NativeSwipeHarness();
      edge.index=1+sign;
      edge.drag(sign*128);
      edge.drain("first/last page", -sign*128);
    }
    for (String mode : List.of("page","replace","down","cancel","overlay","background","disabled","suppressed","overshoot")) {
      NativeSwipeHarness f = new NativeSwipeHarness();
      f.drag(160);
      switch (mode) {
        case "page" -> f.index++;
        case "replace" -> f.videos.set(1, new ShortVideoItem());
        case "down" -> f.event(MotionEvent.ACTION_DOWN,1,0,0);
        case "cancel" -> f.event(MotionEvent.ACTION_CANCEL,1,0,0);
        case "overlay" -> f.playbackToolbarOverlay = new Object();
        case "background" -> f.activityResumed = false;
        case "disabled" -> f.enabled = false;
        case "suppressed" -> f.suppressPagerGestureCommit = true;
        case "overshoot" -> f.list.top = f.list.getPaddingTop()+80;
      }
      f.drain(mode);
    }
    NativeSwipeHarness newer = new NativeSwipeHarness();
    newer.drag(160); newer.drag(-200);
    newer.list.queue.get(0).run();
    if (!newer.list.scrolls.isEmpty()) throw new AssertionError("old post consumed the next release");
    newer.drain("newer gesture", -1400);
    for (String mode : List.of("horizontal","pinch","idle")) {
      NativeSwipeHarness f = new NativeSwipeHarness();
      f.event(MotionEvent.ACTION_DOWN,1,0,0);
      if (mode.equals("pinch")) f.event(MotionEvent.ACTION_POINTER_DOWN,2,0,0);
      if (mode.equals("idle")) f.list.state=0;
      f.event(MotionEvent.ACTION_UP,1,mode.equals("horizontal") ? 300 : 0,160);
      if (f.list.fling.onFling(0,2400) || f.list.fallback!=1) throw new AssertionError("pager lost "+mode);
      f.drain(mode);
    }
  }

  static void expectSwipe(float distance, float speed, float fraction, int expected) {
    for (int sign : new int[] {1, -1}) {
      int actual = NativeShortVideoSwipe.direction(sign * distance, sign * speed, sign * fraction);
      if (actual != sign * expected) throw new AssertionError(
          "swipe " + sign * distance + "dp, velocity " + sign * speed + ", page " + sign * fraction
          + " expected " + sign * expected + ", got " + actual);
    }
  }

  static int duration(float remaining, float speed) {
    int ms = NativeShortVideoSwipe.durationMs(remaining, speed);
    if (ms < 140 || ms > 280) throw new AssertionError("duration outside 140–280 ms: " + ms);
    if (ms != NativeShortVideoSwipe.durationMs(-remaining, -speed)
        || ms != NativeShortVideoSwipe.durationMs(remaining, -speed)) {
      throw new AssertionError("animation must be symmetric at " + remaining + ", " + speed);
    }
    return ms;
  }

  public static void main(String[] args) {
    verifyListener();
    expectSwipe(0, 0, 0, 0);
    expectSwipe(15.9f, 4200, .02f, 0);
    expectSwipe(25, 100, .03f, 0);
    expectSwipe(36, 100, .045f, 0);
    expectSwipe(36, 1200, .045f, 1);
    expectSwipe(64, 0, .08f, 1);
    expectSwipe(180, 100, .22f, 1);
    expectSwipe(80, -1100, .1f, 0);
    expectSwipe(440, -1100, .55f, 1);

    // Allow ties from millisecond rounding, but reject a constant duration.
    for (float speed : new float[] {0, 100, 650, 1200, 3200, 16000}) {
      int previous = 0;
      for (int step = 0; step <= 20; step++) {
        float remaining = step / 20f;
        int ms = duration(remaining, speed);
        if (ms < previous) throw new AssertionError("shorter distance took longer at " + speed);
        if (duration(remaining, speed + 600) > ms) throw new AssertionError("more speed took longer at " + remaining);
        previous = ms;
      }
      if (duration(.25f, speed) >= duration(.9f, speed)) throw new AssertionError("distance has no effect");
    }
    if (duration(.8f, 2400) >= duration(.8f, 100)) throw new AssertionError("release speed has no effect");
    System.out.println("native-short-video-swipe: Activity release ownership, pager fallback, direction and settling duration passed");
  }
}
`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000, ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}

function javaTool(name) {
  const executable = process.platform === "win32" ? name + ".exe" : name;
  return process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", executable) : executable;
}

const base = fs.realpathSync(os.tmpdir());
const folder = fs.mkdtempSync(path.join(base, "fanhao-native-swipe-"));
try {
  const probe = path.join(folder, "NativeSwipeHarness.java");
  fs.writeFileSync(probe, harness);
  run(javaTool("javac"), ["-encoding", "UTF-8", "-d", folder, source, probe]);
  process.stdout.write(run(javaTool("java"), ["-cp", folder, "local.fanhao.library.NativeSwipeHarness"]));
} finally {
  const target = fs.realpathSync(folder);
  assert.equal(target, folder);
  assert.equal(path.dirname(target), base);
  assert(path.basename(target).startsWith("fanhao-native-swipe-"));
  if (process.platform === "win32") {
    run("powershell.exe", ["-NoProfile", "-Command", "Remove-Item -LiteralPath $env:FANHAO_SWIPE_FIXTURE -Recurse -Force -ErrorAction Stop"],
      { env: { ...process.env, FANHAO_SWIPE_FIXTURE: target } });
  } else fs.rmSync(target, { recursive: true });
}
