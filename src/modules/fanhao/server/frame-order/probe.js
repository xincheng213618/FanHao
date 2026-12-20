import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const sampleSize = 120;
const roundMs = seconds => Math.round(seconds * 1e6) / 1000;

// Distinguish incomplete media from a failed process, interrupted read or
// pause/stop signal. Only the former is a conclusive single-file review.
export class SourceDecodeMismatch extends Error {}

function probe(file, executable, interval, verification) {
  const args = ["-v", "error", "-protocol_whitelist", "file", "-threads", interval ? "4" : "8"];
  const checkAudio = verification?.audioSamples !== undefined;
  const sourceFrames = verification?.sourceFrames;
  if (!checkAudio) args.push("-select_streams","V:0");
  if (verification) args.push("-err_detect", "explode");
  // A damaged composition table may trim frames at the start of playback.
  // Count all coded samples before evaluating the proposed clock.
  if (sourceFrames !== undefined) args.push("-ignore_editlist", "1");
  if (interval) args.push("-read_intervals", interval);
  // Packet PTS can go backwards in a healthy stream with B-frames. Compare decoded
  // frame PTS instead. best_effort_timestamp can hide the very error we want.
  args.push("-show_entries", "frame=media_type,pts,pts_time,pict_type:stream=codec_type,codec_name,duration,start_time,nb_frames:format=duration",
    "-of", "compact", file);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const stats = { frames: 0, bFrames: 0, backwards: 0, afterB: 0, equal: 0, missing: 0, maxMs: 0 };
    let previous, stream, duration, error = "", timedOut = false, failure;
    let previousAudio, audioCount, decodedAudio = 0, badAudio = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 90_000);
    child.stdout.on("data", () => timer.refresh());
    child.stderr.on("data", data => { if (error.length < 500) error += data.toString().slice(0, 500); });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", line => {
      if (line.startsWith("stream|")) {
        const entry = Object.fromEntries(line.split("|").slice(1).map(pair => pair.split("=")));
        if (checkAudio && entry.codec_type === "audio") audioCount = Number(entry.nb_frames);
        else stream = entry;
      } else if (line.startsWith("format|")) {
        duration = Number(line.match(/\|duration=([\d.]+)/)?.[1]);
      } else if (line.startsWith("frame|")) {
        const pts = Number(line.match(/\|pts=(-?\d+)/)?.[1]);
        if (checkAudio && line.includes("|media_type=audio|")) {
          if (!Number.isSafeInteger(pts) || pts <= previousAudio) badAudio = true;
          previousAudio = pts;
          decodedAudio++;
          return;
        }
        stats.frames++;
        const type = line.match(/\|pict_type=(\w)/)?.[1] ?? "?";
        if (type === "B") stats.bFrames++;
        const time = Number(line.match(/\|pts_time=(-?[\d.]+)/)?.[1]);
        if (verification && !failure) {
          try {
            if (verification.timeline && pts !== verification.timeline[stats.frames - 1]) {
              throw new Error("第 " + stats.frames + " 个显示帧与预期时间表不符");
            }
            if (stats.frames % 120 === 0) verification.progress?.(stats.frames,sourceFrames ?? verification.timeline.length);
          } catch (err) {
            failure = err;
            child.kill();
          }
        }
        if (!Number.isSafeInteger(pts) || !Number.isFinite(time)) {
          stats.missing++;
          previous = undefined;
          return;
        }
        stats.start ??= time;
        if (previous && pts < previous.pts) {
          stats.backwards++;
          if (previous.type === "B") stats.afterB++;
          stats.maxMs = Math.max(stats.maxMs, roundMs(previous.time - time));
          stats.first ??= `${previous.type} ${previous.time}s → ${type} ${time}s`;
        } else if (previous && pts === previous.pts) {
          stats.equal++;
        }
        previous = { pts, time, type };
      }
    });
    child.once("error", reject);
    child.once("close", code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (timedOut) return reject(new Error("ffprobe 超过 90 秒无输出"));
      error = error.trim().replace(/\s+/g, " ");
      // An edit list can discard a whole GOP before the first visible frame.
      // Only widen a clean, empty head sample, never retry a decoder error.
      if (interval === `%+#${sampleSize}` && code === 0 && stream && !stats.frames && !error) {
        return resolve(probe(file, executable, `%+#${sampleSize * 6}`));
      }
      if (code !== 0 || !stream || !stats.frames) {
        return reject(new Error(error || (code !== 0 ? `ffprobe 退出码 ${code}` : "未解码到视频帧")));
      }
      const badSound = checkAudio && (badAudio || decodedAudio !== verification.audioSamples || audioCount !== decodedAudio);
      if (sourceFrames !== undefined) {
        // Backwards PTS are the reason for this review. The unmodified
        // bitstream must already decode in full, even with the wrong PTS.
        if (stats.frames !== sourceFrames || Number(stream.nb_frames) !== sourceFrames) {
          return reject(new SourceDecodeMismatch("原片全片解码未通过，视频帧 " + stats.frames + " / " + sourceFrames + "，请核对完整片源"));
        }
        if (badSound) return reject(new SourceDecodeMismatch("原片音轨解码或样本数复核未通过，请核对完整片源"));
        if (error || stats.missing) return reject(new SourceDecodeMismatch("原片全片解码出现错误或缺少时间戳，请核对完整片源"));
      } else if (badSound) {
        return reject(new Error("音轨解码或样本数复核未通过，保留原片"));
      }
      if (verification?.timeline && (error || stats.frames !== verification.timeline.length ||
          Number(stream.nb_frames) !== verification.timeline.length || stats.equal || stats.backwards || stats.missing)) {
        return reject(new Error("副本全片解码未通过，保留原片"));
      }
      resolve({ ...stats, error, codec: stream.codec_name, duration: Number(stream.duration) || duration,
        origin: Number(stream.start_time) || 0, count: Number(stream.nb_frames) });
    });
  });
}

export function verifySourceSamples(file, executable, frameCount, audioSamples, progress) {
  if (![frameCount,audioSamples].every(n => Number.isSafeInteger(n) && n > 0)) throw new Error("缺少原片音视频样本数");
  return probe(file, executable, null, {sourceFrames:frameCount,audioSamples,progress});
}

export function verifyDecodedTimeline(file, executable, timeline, progress, audioSamples) {
  if (!(timeline instanceof Float64Array) || !timeline.length) throw new Error("缺少显示时间表");
  return probe(file, executable, null, {timeline,progress,audioSamples});
}

export async function inspect(file, executable, full, checkpoint = () => {}) {
  checkpoint();
  const head = await probe(file, executable, full ? null : `%+#${sampleSize}`);
  const sections = [head], warnings = new Set();
  if (head.error) warnings.add(head.error);
  const shortClip = head.count > 0 && head.count <= sampleSize;
  if (!full && !shortClip) {
    if (head.duration > 0) {
      for (const fraction of [0.5, 0.9]) {
        checkpoint();
        const seek = (head.origin + head.duration * fraction).toFixed(6);
        try {
          // Separate runs reset the previous PTS at each seek. A long GOP may
          // put multiple seeks on the same keyframe. Count that window once.
          const part = await probe(file, executable, `${seek}%+#${sampleSize}`);
          if (part.error) warnings.add(part.error);
          if (part.start === undefined || !sections.some(s => s.start === part.start)) sections.push(part);
        } catch (error) { warnings.add(`${seek}s 附近：${error.message}`); }
      }
    } else warnings.add("时长未知，仅检查开头");
  }
  const result = { file, codec: head.codec, starts: sections.map(s => s.start ?? "?").join(" / "),
    maxMs: Math.max(...sections.map(s => s.maxMs)), first: sections.find(s => s.first)?.first,
    warning: [...warnings].join(" | ") };
  for (const key of ["frames", "bFrames", "backwards", "afterB", "equal", "missing"]) {
    result[key] = sections.reduce((n, s) => n + s[key], 0);
  }
  const review = result.warning || result.equal || result.missing;
  result.status = result.backwards ? "PTS回退" : review ? "需复核" : "未见异常";
  return result;
}
