import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { commitDoubles } from "./fixtures/native-video-progress-commit-doubles.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeRoot = path.join(root, "android-client/android/app/src/main/java/local/fanhao/library");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-native-video-progress-"));
const javaHome = String(process.env.JAVA_HOME || "").trim() || "C:\\Program Files\\Android\\openjdk\\jdk-21.0.8";
const executable = (name) => fs.existsSync(path.join(javaHome, "bin", `${name}.exe`))
  ? path.join(javaHome, "bin", `${name}.exe`) : name;

// Execute the actual Activity lifecycle/timeline methods and actual delivery helper.
// Only Android UI, player, and JSON dependencies are doubled; no Gradle, device,
// network, or wall-clock sleep is used. The Java harness intercepts URL connections.
const doubles = {
  "android/os/Handler.java": `package android.os;
    import java.util.ArrayList;
    public class Handler {
      public static final ArrayList<Handler> receiptHandlers = new ArrayList<>();
      public Handler() {}
      public Handler(Looper looper) { receiptHandlers.add(this); }
      public final ArrayList<Runnable> pending = new ArrayList<>();
      public long lastDelay;
      public boolean post(Runnable task) { pending.add(task); lastDelay = 0; return true; }
      public boolean postDelayed(Runnable task, long delay) {
        pending.add(task); lastDelay = delay; return true;
      }
      public void removeCallbacks(Runnable task) { pending.removeIf(value -> value == task); }
      public void runPending() {
        ArrayList<Runnable> batch = new ArrayList<>(pending); pending.clear();
        for (Runnable task : batch) task.run();
      }
    }`,
  "androidx/media3/common/Player.java": `package androidx.media3.common;
    public interface Player {
      int STATE_IDLE = 1, STATE_BUFFERING = 2, STATE_READY = 3, STATE_ENDED = 4;
    }`,
  "android/net/Uri.java": `package android.net;
    public class Uri {
      public static Uri parse(String value) { return new Uri(); }
    }`,
  "androidx/media3/common/MediaItem.java": `package androidx.media3.common;
    import android.net.Uri;
    import java.util.List;
    public class MediaItem {
      public static class Builder {
        public Builder setUri(Uri uri) { return this; }
        public Builder setSubtitleConfigurations(List<Object> tracks) { return this; }
        public MediaItem build() { return new MediaItem(); }
      }
    }`,
  "androidx/media3/exoplayer/ExoPlayer.java": `package androidx.media3.exoplayer;
    import androidx.media3.common.MediaItem;
    import androidx.media3.common.Player;
    public class ExoPlayer {
      public long position = 12500, duration = 120000;
      public int playbackState = Player.STATE_READY;
      public boolean released, paused;
      public int reads, pauses, releases, preparations;
      private void touch() { if (released) throw new IllegalStateException("released player"); }
      public long getCurrentPosition() { touch(); reads++; return position; }
      public int getPlaybackState() { touch(); reads++; return playbackState; }
      public long getDuration() { touch(); reads++; return duration; }
      public void setMediaItem(MediaItem item) { touch(); }
      public void prepare() { touch(); preparations++; }
      public void seekTo(long value) { touch(); position = value; }
      public void setPlayWhenReady(boolean ready) { touch(); paused = !ready; }
      public void pause() { touch(); pauses++; paused = true; }
      public void release() { touch(); releases++; released = true; }
    }`,
  "org/json/JSONObject.java": String.raw`package org.json;
    import java.util.LinkedHashMap;
    import java.util.Map;
    public class JSONObject {
      private final Map<String, Object> values = new LinkedHashMap<>();
      public JSONObject put(String key, Object value) { values.put(key, value); return this; }
      private static String quote(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
      }
      public String toString() {
        StringBuilder result = new StringBuilder("{");
        for (Map.Entry<String, Object> entry : values.entrySet()) {
          if (result.length() > 1) result.append(',');
          Object value = entry.getValue();
          result.append(quote(entry.getKey())).append(':');
          result.append(value instanceof String ? quote((String) value) : String.valueOf(value));
        }
        return result.append('}').toString();
      }
    }`,
  "local/fanhao/library/NativeVideoProgressHostBase.java": `package local.fanhao.library;
    import android.os.Handler;
    import androidx.media3.exoplayer.ExoPlayer;
    abstract class NativeVideoProgressHostBase {
      final Handler handler = new Handler();
      final Runnable statusHideRunnable = () -> {};
      final Runnable overlayHideRunnable = () -> {};
      ExoPlayer player = new ExoPlayer();
      String progressUrl = "http://progress.test/api/progress", workId = "work-original";
      double probedDurationSeconds;
      long streamOffsetMs, lastProgressAt;
      int barsHidden, pauseCallbacks, resumeCallbacks, destroyCallbacks;
      abstract void reportProgress(boolean force);
      abstract Runnable ticker();
      protected void onPause() { pauseCallbacks++; }
      protected void onResume() { resumeCallbacks++; }
      protected void onDestroy() { destroyCallbacks++; }
      void hideSystemBars() { barsHidden++; }
    }`
};

try {
  const sources = [];
  const activity = fs.readFileSync(path.join(nativeRoot, "NativePlayerActivity.java"), "utf8").replace(/\r\n/g, "\n");
  const member = (name) => {
    const method = activity.match(new RegExp(`  (?:private|protected) (?:boolean|void|long) ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`))?.[0];
    assert(method, `missing production Activity method: ${name}`);
    return method.replace("private ", "final ");
  };
  const ticker = activity.match(/  private final Runnable progressTicker = new Runnable\(\) \{[\s\S]*?\n  \};/)?.[0];
  assert(ticker, "missing production Activity progress ticker");
  const onCreate = activity.match(/  protected void onCreate\([^\n]+\) \{[\s\S]*?\n  \}/)?.[0];
  assert(onCreate, "missing production Activity creation method");
  assert(activity.includes('public static final String EXTRA_PROGRESS_RECEIVER = "progressReceiver";'), "Activity/Plugin Intent key must match the compiled boundary constant");
  assert(onCreate.includes("getParcelableExtra(EXTRA_PROGRESS_RECEIVER)"), "Activity must read the Intent receipt endpoint");
  assert(onCreate.includes("progress = createProgress(progressReceiver, progressUrl, getIntent().getStringExtra(EXTRA_PROGRESS_AUTH_TOKEN))"), "Activity must connect the captured session and receipt writer before playback");
  assert(onCreate.indexOf("progress = createProgress") < onCreate.indexOf("playUrl("), "receipt writer must exist before player startup");
  const createProgress = activity.match(/  private static NativePlaybackProgress createProgress\([^)]*\) \{[\s\S]*?\n  \}/)?.[0];
  assert(createProgress, "static Activity receipt factory must not capture the Activity");
  Object.assign(doubles, commitDoubles);
  doubles["local/fanhao/library/NativeVideoProgressHost.java"] = `package local.fanhao.library;
    import android.app.Activity;
    import android.net.Uri;
    import android.os.ResultReceiver;
    import android.util.Log;
    import androidx.media3.common.MediaItem;
    import androidx.media3.common.Player;
    import java.util.List;
    final class NativeVideoProgressHost extends NativeVideoProgressHostBase {
      static final String TAG = "fixture";
      final Subtitles subtitles = new Subtitles();
      static final class Subtitles {
        List<Object> configurations(long offset) { return List.of(); }
      }
      final NativePlaybackProgress progress;
      NativeVideoProgressHost(NativePlaybackProgress progress) { this.progress = progress; }
      @Override Runnable ticker() { return progressTicker; }
      ${ticker}
      ${member("reportProgress")}
      ${member("onPause")}
      ${member("onResume")}
      ${member("onDestroy")}
      ${member("playUrl")}
      ${member("secondsToMs")}
      ${member("hasText")}
      ${createProgress.replace("private static", "static")}
    }`;
  for (const [relative, source] of Object.entries(doubles)) {
    const target = path.join(tempRoot, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
    sources.push(target);
  }
  sources.push(path.join(nativeRoot, "NativePlaybackProgress.java"));
  sources.push(path.join(nativeRoot, "ServerAuthSession.java"));
  sources.push(path.join(nativeRoot, "FanHaoPlayerPlugin.java"));
  sources.push(path.join(root, "tests/fixtures/LegacyNativeVideoProgressHost.java"));
  sources.push(path.join(root, "tests/fixtures/NativeVideoProgressHarness.java"));
  sources.push(path.join(root, "tests/fixtures/NativeVideoProgressCommitHarness.java"));
  const compiled = spawnSync(executable("javac"), ["-encoding", "UTF-8", "-d", tempRoot, ...sources], {
    cwd: root, encoding: "utf8", timeout: 30000
  });
  assert.equal(compiled.status, 0, `native video progress harness must compile:\n${compiled.error || compiled.stderr || compiled.stdout}`);
  const executed = spawnSync(executable("java"), ["-cp", tempRoot, "local.fanhao.library.NativeVideoProgressHarness"], {
    cwd: root, encoding: "utf8", timeout: 30000
  });
  assert.equal(executed.status, 0, `native video progress harness must pass:\n${executed.error || ""}\n${executed.stderr}\n${executed.stdout}`);
  process.stdout.write(executed.stdout);
  const committed = spawnSync(executable("java"), ["-cp", tempRoot, "local.fanhao.library.NativeVideoProgressCommitHarness"], {
    cwd: root, encoding: "utf8", timeout: 30000
  });
  assert.equal(committed.status, 0, `native progress receipt harness must pass:\n${committed.error || ""}\n${committed.stderr}\n${committed.stdout}`);
  process.stdout.write(committed.stdout);
} finally {
  // Verify the exact disposable child before recursive cleanup, including on Windows.
  const resolvedTemp = fs.realpathSync(tempRoot);
  assert.equal(path.dirname(resolvedTemp), fs.realpathSync(os.tmpdir()));
  assert(path.basename(resolvedTemp).startsWith("fanhao-native-video-progress-"));
  if (process.platform === "win32") {
    const cleaned = spawnSync("powershell.exe", ["-NoProfile", "-Command",
      `Remove-Item -LiteralPath '${resolvedTemp.replace(/'/g, "''")}' -Recurse -Force`
    ], { encoding: "utf8", timeout: 10000 });
    assert.equal(cleaned.status, 0, `temporary fixture cleanup failed:\n${cleaned.error || cleaned.stderr}`);
  } else {
    fs.rmSync(resolvedTemp, { recursive: true, force: true });
  }
}
