import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { rebuild, UNSUPPORTED_SEGMENT_TIMING } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { UnsupportedFrameOrder } from "../src/modules/fanhao/server/frame-order/picture-order.js";
import {
  inspect, SourceDecodeMismatch, verifyDecodedTimeline, verifySourceSamples,
} from "../src/modules/fanhao/server/frame-order/probe.js";
import { copyPath, driveOf, initStore, openStore, signature } from "../src/modules/fanhao/server/frame-order/store.js";

const ffprobe = process.env.FFPROBE_PATH || "ffprobe";
const period = 1500; // 60 fps, 90000 video ticks per second

function encode(file, count, short) {
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin", "-v", "error", "-n",
    "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=60:duration=" + Math.ceil(count / 60),
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=" + ((count + (short ? -2 : 1)) / 60).toFixed(3),
    "-map", "0:v:0", "-map", "1:a:0", "-vf", "trim=end_frame=" + count,
    "-c:v", "libx264", "-threads:v", "1", "-bf", "3", "-g", "61",
    "-x264-params", "b-adapt=0:b-pyramid=normal:scenecut=0:open-gop=0:keyint=61",
    ...(short ? ["-forced-idr", "1", "-force_key_frames", "expr:eq(n,2)"] : []),
    // ALAC avoids AAC encoder priming differences between FFmpeg releases.
    "-c:a", "alac", "-threads:a", "1", "-video_track_timescale", "90000", file,
  ], { windowsHide: true, timeout: 30000 });
  return fs.readFileSync(file);
}

// Walk only the synthetic file's boxes. In particular, never mistake the
// audio stts for the video one, or compressed media bytes for a box name.
function layout(bytes) {
  function box(name, parent, ordinal = 0) {
    const end = parent === undefined ? bytes.length : parent + bytes.readUInt32BE(parent);
    for (let i = parent === undefined ? 0 : parent + 8; i < end;) {
      const size = bytes.readUInt32BE(i);
      assert.ok(size >= 8 && i + size <= end);
      if (bytes.toString("ascii", i + 4, i + 8) === name && ordinal-- === 0) return i;
      i += size;
    }
    assert.fail("Expected " + name + " in synthetic MP4");
  }
  const moov = box("moov"), video = box("trak", moov), audio = box("trak", moov, 1);
  assert.equal(moov + bytes.readUInt32BE(moov), bytes.length);
  const mdia = box("mdia", video), minf = box("minf", mdia), stbl = box("stbl", minf);
  const handler = box("hdlr", mdia);
  assert.equal(bytes.toString("ascii", handler + 16, handler + 20), "vide");
  return {
    moov, audio: bytes.subarray(audio, audio + bytes.readUInt32BE(audio)),
    parents: [moov, video, mdia, minf, stbl], table: name => box(name, stbl),
    mvhd: box("mvhd", moov), mdhd: box("mdhd", mdia), tkhd: box("tkhd", video),
    elst: box("elst", box("edts", video)),
  };
}

function expand(bytes, table) {
  const values = [];
  for (let i = 0; i < bytes.readUInt32BE(table + 12); i++) {
    const n = bytes.readUInt32BE(table + 16 + 8 * i);
    assert.ok(n > 0 && n <= 732);
    values.push(...Array(n).fill(bytes.readUInt32BE(table + 20 + 8 * i)));
  }
  return values;
}

function damage(original, short, count, perturb = false) {
  const bytes = Buffer.from(original);
  const { parents, table, mvhd, mdhd, tkhd, elst } = layout(bytes);
  assert.equal(bytes.readUInt32BE(mvhd + 20), 1000);
  assert.equal(bytes.readUInt32BE(mdhd + 20), 90000);
  assert.equal(bytes.readUInt32BE(elst + 12), 1);
  assert.equal(bytes.readUInt32BE(table("stsz") + 16), count);
  const ctts = table("ctts"), stts = table("stts"), oldSize = bytes.readUInt32BE(stts);
  const originalShift = bytes.readInt32BE(elst + 20);
  const ranks = expand(bytes, ctts).map((offset, i) => i + (offset - originalShift) / period);
  assert.deepEqual(ranks.slice(0, short ? 3 : 5), short ? [0, 1, 2] : [0, 4, 2, 1, 3]);
  const durations = Array(count).fill(period);
  if (short) {
    durations.splice(0, 3, 1, 1, period - 2);
  } else {
    // Closed 61-frame GOPs. Each IDR is preceded by four quarter
    // intervals and followed by a four-period advance to the next P.
    durations.splice(0, 4, 3000, 750, 750, 7500);
    for (let key = 61; key < count; key += 61) {
      assert.equal(ranks[key], key);
      durations.fill(375, key - 5, key - 1);
      durations[key - 1] = 6000;
    }
    assert.deepEqual(ranks.slice(-4), [count - 1, count - 3, count - 4, count - 2]);
    durations.fill(375, count - 5);
  }
  if (perturb) {
    durations[134] += 125;
    durations[135] -= 125;
  }
  const movieMs = Math.round((count + (short ? -2 : 1)) * period / 90);
  bytes.writeUInt32BE(movieMs, mvhd + 24);
  bytes.writeUInt32BE(movieMs, tkhd + 28);
  bytes.writeUInt32BE(movieMs, elst + 16);
  bytes.writeInt32BE(short ? 0 : 3000, elst + 20);
  bytes.writeUInt32BE(movieMs * 90, mdhd + 24);
  bytes.write("free", ctts + 4);
  // One stts entry per sample keeps the timing experiment independent
  // of the repairer's run compression and preserves every chunk offset.
  const replacement = Buffer.alloc(16 + 8 * count);
  replacement.writeUInt32BE(replacement.length);
  replacement.write("stts", 4);
  replacement.writeUInt32BE(count, 12);
  durations.forEach((d, i) => {
    replacement.writeUInt32BE(1, 16 + i * 8);
    replacement.writeUInt32BE(d, 20 + i * 8);
  });
  for (const pos of parents) bytes.writeUInt32BE(bytes.readUInt32BE(pos) + replacement.length - oldSize, pos);
  return Buffer.concat([bytes.subarray(0, stts), replacement, bytes.subarray(stts + oldSize)]);
}

function run(file, output, options) {
  const source = fs.openSync(file, "r");
  try {
    const dest = output ? fs.openSync(output, options.verifyOnly ? "r" : "wx+") : null;
    try { return rebuild(source, dest, undefined, options); }
    finally { if (dest !== null) fs.closeSync(dest); }
  } finally { fs.closeSync(source); }
}

for (const kind of ["reference-clock", "short-start"]) {
  test(kind + " recovery requires explicit recheck and exact decoded PTS for every frame", async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-clock-"));
    const [encoded, source, output, altered] = ["encoded", "source", "output", "altered"]
      .map(name => path.join(root, name + ".mp4"));
    t.after(() => {
      for (const file of [encoded, source, output, altered]) if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.rmdirSync(root);
    });
    const short = kind === "short-start", count = short ? 242 : 244;
    const original = encode(encoded, count, short);
    const broken = damage(original, short, count);
    fs.writeFileSync(source, broken);
    const expected = Float64Array.from({ length: count }, (_, i) =>
      short ? (i < 3 ? i : (i - 2) * period) : i * period);
    const options = { recoverTiming: true };
    assert.equal((await inspect(source, ffprobe, true)).status, "PTS回退");
    assert.throws(() => run(source, null), error =>
      error instanceof UnsupportedFrameOrder && error.message === UNSUPPORTED_SEGMENT_TIMING);
    const analyzed = run(source, null, options);
    assert.equal(analyzed.clock.kind, kind);
    assert.deepEqual(analyzed.timeline, expected);
    const sourceProgress = [];
    const checked = await verifySourceSamples(source, ffprobe, count, analyzed.audioSamples,
      (n, total) => sourceProgress.push([n, total]));
    assert.ok(checked.backwards > 0);
    assert.equal(checked.frames, count);
    assert.deepEqual(sourceProgress, [[120, count], [240, count]]);
    await assert.rejects(verifySourceSamples(source, ffprobe, count + 1, analyzed.audioSamples),
      error => error instanceof SourceDecodeMismatch && /原片全片解码/.test(error.message));
    await assert.rejects(verifySourceSamples(source, ffprobe, count, analyzed.audioSamples + 1),
      error => error instanceof SourceDecodeMismatch && /音轨/.test(error.message));
    const fixed = run(source, output, options);
    assert.equal(fixed.count, count);
    assert.ok(fixed.moved > 0);
    assert.deepEqual(fixed.clock, analyzed.clock);
    assert.deepEqual(fixed.timeline, expected);
    assert.deepEqual(run(source, output, { ...options, verifyOnly: true }), fixed);
    assert.deepEqual(fs.readFileSync(source), broken);

    const copy = fs.readFileSync(output), before = layout(original), after = layout(copy);
    assert.deepEqual(copy.subarray(0, after.moov), original.subarray(0, before.moov));
    assert.deepEqual(after.audio, before.audio);
    assert.deepEqual(expand(copy, after.table("ctts")), expand(original, before.table("ctts")));
    const durations = expand(copy, after.table("stts"));
    assert.equal(durations.length, count);
    const end = copy.readUInt32BE(after.elst + 16) * 90;
    assert.equal(end, (short ? 4000 : 4083) * 90);
    assert.equal(copy.readUInt32BE(after.tkhd + 28), end / 90);
    assert.equal(durations.reduce((a, b) => a + b, 0), end);
    assert.equal(copy.readUInt32BE(after.mdhd + 24), end);
    const progress = [];
    assert.ok(fixed.audioSamples > 0);
    const verified = await verifyDecodedTimeline(output, ffprobe, fixed.timeline, (n, total) => progress.push([n, total]), fixed.audioSamples);
    await assert.rejects(verifyDecodedTimeline(output, ffprobe, fixed.timeline, undefined, fixed.audioSamples + 1), /音轨解码/);
    assert.equal(verified.frames, count);
    assert.ok(verified.bFrames > 0);
    assert.deepEqual(progress, [[120, count], [240, count]]);
    const longer = Float64Array.of(...expected, end);
    await assert.rejects(verifyDecodedTimeline(output, ffprobe, longer), /全片解码未通过/);

    // Move just the final composition offset by one tick. This need not
    // create a backwards PTS but must still fail full timeline validation.
    const ctts = after.table("ctts");
    const finalOffset = ctts + copy.readUInt32BE(ctts) - 4;
    copy.writeUInt32BE(copy.readUInt32BE(finalOffset) + 1, finalOffset);
    fs.writeFileSync(altered, copy);
    await assert.rejects(verifyDecodedTimeline(altered, ffprobe, fixed.timeline), /显示帧与预期时间表不符/);
    assert.throws(() => run(source, altered, { ...options, verifyOnly: true }), /写入的索引不一致/);
    assert.deepEqual(fs.readFileSync(altered), copy);

    const damaged = damage(original, short, count, true);
    fs.writeFileSync(altered, damaged);
    assert.throws(() => run(altered, null, options), UnsupportedFrameOrder);
    assert.deepEqual(fs.readFileSync(altered), damaged);

    // A plausible clock is insufficient if the keyframe index disagrees
    // with the actual IDRs. Shift the second sync marker by one sample.
    const wrongKey = Buffer.from(broken);
    const key = layout(wrongKey).table("stss") + 20;
    wrongKey.writeUInt32BE(wrongKey.readUInt32BE(key) + 1, key);
    fs.writeFileSync(altered, wrongKey);
    assert.throws(() => run(altered, null, options), /关键帧表与实际 IDR 不一致/);
  });
}

async function runWorker(job, dbFile) {
  const messages = [];
  const worker = new Worker(new URL("../src/modules/fanhao/server/frame-order/worker.js", import.meta.url), {
    workerData: { job, dbFile, ffprobePath: ffprobe, control: new SharedArrayBuffer(4) },
  });
  worker.on("message", message => messages.push(message));
  const code = await new Promise((resolve, reject) => worker.once("error", reject).once("exit", resolve));
  assert.equal(code, 0);
  assert.equal(messages.at(-1)?.finished, true, messages.at(-1)?.failed);
  assert.ok(!messages.some(m => m.installed));
  return messages;
}

async function recheckSource(t, bytes, count, damaged) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-clock-scan-"));
  const source = path.join(root, "source.mp4"), dbFile = path.join(root, "test.sqlite");
  const db = openStore(dbFile);
  t.after(() => {
    db.close();
    for (const file of [source, dbFile, dbFile + "-wal", dbFile + "-shm"]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(root);
  });
  fs.writeFileSync(source, bytes);
  const sig = signature(fs.lstatSync(source, { bigint: true }));
  initStore(db);
  // A skipped repair keeps an ineligible discovery in the cache. Only a
  // single-file recheck should bypass it and examine the source again.
  const addJob = db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,state,created,parent,recheckOf) " +
    "VALUES(?,?,?,?,?,0,1,?,?,?,?)");
  const drive = driveOf(root);
  addJob.run(1, "scan", root, root, drive, "done", Date.now(), null, null);
  addJob.run(2, "repair", root, root, drive, "done", Date.now(), 1, null);
  addJob.run(3, "scan", root, root, drive, "running", Date.now(), null, 2);
  const insert = db.prepare("INSERT INTO files(id,job,file,signature,state,note,original) VALUES(?,?,?,?,?,?,?)");
  insert.run(1, 1, source, sig, "risk", "PTS回退 · 已跳过，保留原片 · " + UNSUPPORTED_SEGMENT_TIMING, null);
  insert.run(2, 2, source, sig, "skip", "已保留原片 · " + UNSUPPORTED_SEGMENT_TIMING, 1);
  insert.run(3, 3, source, sig, "index", "", null);
  const history = db.prepare("SELECT * FROM files WHERE id<>3 ORDER BY id");
  const before = history.all();
  const job = db.prepare("SELECT * FROM jobs WHERE id=3").get();
  const messages = await runWorker(job, dbFile);
  const row = db.prepare("SELECT * FROM files WHERE id=3").get();
  assert.equal(row.state, damaged ? "review" : "risk", row.note);
  assert.equal(row.eligible, damaged ? 0 : 1, row.note);
  assert.match(row.note, damaged ? /原片全片解码/ : /已核对全片编码时钟.*原片全片解码通过/);
  assert.ok(row.backwards > 0);
  assert.equal(row.reused, 0);
  assert.ok(messages.some(m => m.stage === "原片全片解码" && m.unit === "frames" && m.total === count));
  assert.deepEqual([row.output, row.outputSig, row.temp, row.tempId], [null, null, null, null]);
  assert.deepEqual(history.all(), before);
  assert.equal(db.prepare("SELECT count(*) AS n FROM jobs").get().n, 3);
  assert.equal(db.prepare("SELECT count(*) AS n FROM swaps").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM repair_retries").get().n, 0);
  assert.equal(fs.existsSync(path.dirname(copyPath(source))), false);
  assert.equal(signature(fs.lstatSync(source, { bigint: true })), sig);
  assert.deepEqual(fs.readFileSync(source), bytes);
}

test("a damaged slice outside the three sample windows cannot be installed after a clock recheck", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-clock-reject-"));
  const [encoded, source, output, dbFile] = ["encoded.mp4", "source.mp4", "output.mp4", "test.sqlite"]
    .map(name => path.join(root, name));
  const dir = path.dirname(copyPath(source));
  const db = openStore(dbFile);
  t.after(() => {
    db.close();
    for (const file of [encoded, source, output, dbFile, dbFile + "-wal", dbFile + "-shm"]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
    fs.rmdirSync(root);
  });
  const count = 732;
  const intact = damage(encode(encoded, count, false), false, count);
  const bytes = Buffer.from(intact);
  const { packets } = JSON.parse(execFileSync(ffprobe, [
    "-v", "error", "-select_streams", "V:0", "-show_packets", "-show_entries", "packet=pos,size",
    "-of", "json", encoded,
  ], { windowsHide: true, encoding: "utf8", timeout: 30000 }));
  // Damage the payload but keep the MP4 sample length, NAL framing and POC.
  const packet = packets.slice(170, 230).find(({ pos, size }) =>
    Number(size) > 35 && bytes.readUInt32BE(Number(pos)) === Number(size) - 4 && (bytes[Number(pos) + 4] & 31) === 1);
  assert.ok(packet);
  bytes.fill(0, Number(packet.pos) + 12, Number(packet.pos) + Number(packet.size));
  await t.test("single-file scan accepts a fully decodable source with backwards PTS",
    subtest => recheckSource(subtest, intact, count, false));
  await t.test("single-file scan blocks hidden damage before creating a copy",
    subtest => recheckSource(subtest, bytes, count, true));
  fs.writeFileSync(source, bytes);
  const rebuilt = run(source, output, { recoverTiming: true });
  assert.equal((await inspect(output, ffprobe, false)).status, "未见异常");
  await assert.rejects(verifyDecodedTimeline(output, ffprobe, rebuilt.timeline, undefined, rebuilt.audioSamples),
    /全片解码|显示帧与预期时间表不符/);

  initStore(db);
  const drive = driveOf(root), sig = signature(fs.lstatSync(source, { bigint: true }));
  const job = { id: 2, kind: "repair", parent: 1, replaceSource: 1, root, folder: root, drive };
  db.prepare("INSERT INTO jobs(id,kind,root,folder,drive,only4k,quick,state,created,recheckOf) " +
    "VALUES(1,'scan',?,?,?,0,1,'done',?,1)").run(root, root, drive, Date.now());
  const insert = db.prepare("INSERT INTO files(id,job,file,signature,bytes,state,note,original,eligible) " +
    "VALUES(?,?,?,?,?,?,?,?,?)");
  insert.run(1, 0, source, sig, bytes.length, "skip", "已保留原片 · " + UNSUPPORTED_SEGMENT_TIMING, 99, 0);
  insert.run(2, 1, source, sig, bytes.length, "risk", "", null, 1);
  insert.run(3, 2, source, sig, bytes.length, "pending", "", 2, 0);
  const messages = await runWorker(job, dbFile);
  assert.ok(messages.some(m => m.unit === "frames" && m.total === count));
  const row = db.prepare("SELECT * FROM files WHERE id=3").get();
  assert.equal(row.state, "skip");
  assert.match(row.note, /全片解码或显示时间复核未通过/);
  assert.deepEqual([row.output, row.outputSig, row.temp, row.tempId], [null, null, null, null]);
  assert.equal(db.prepare("SELECT eligible FROM files WHERE id=2").get().eligible, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM swaps").get().n, 0);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(signature(fs.lstatSync(source, { bigint: true })), sig);
  assert.deepEqual(fs.readFileSync(source), bytes);
});
