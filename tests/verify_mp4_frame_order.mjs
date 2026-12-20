import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rebuild } from "../src/modules/fanhao/server/frame-order/mp4.js";

const script = fileURLToPath(new URL("../tools/check_mp4_frame_order.mjs", import.meta.url));
const options = { windowsHide: true, timeout: 30_000, encoding: "utf8" };

function run(expected, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], options);
  assert.equal(result.status, expected, result.error?.message || result.stderr || result.stdout);
  return result;
}

// All fixture changes are inside a trailing moov, so media offsets stay valid.
function growBox(input, names, extra, insert) {
  const bytes = Buffer.from(input);
  for (const name of ["moov", "trak", "mdia", "minf", "stbl", ...names]) {
    const at = bytes.indexOf(name, bytes.indexOf("moov")) - 4;
    assert(at > bytes.indexOf("mdat"), name);
    bytes.writeUInt32BE(bytes.readUInt32BE(at) + extra.length, at);
  }
  return Buffer.concat([bytes.subarray(0,insert), extra, bytes.subarray(insert)]);
}

test("compatible AVC parameter sets and independent segment joins preserve every display tick", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-joins-"));
  const file = path.join(root, "input.mp4"), output = path.join(root, "result.mp4");
  t.after(() => {
    for (const name of [file, output]) if (fs.existsSync(name)) fs.unlinkSync(name);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-v","error","-nostdin","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=12",
    "-c:v","libx264","-threads","1","-profile:v","main","-g","120","-bf","3","-video_track_timescale","30000",
    "-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",file
  ], options);
  let input = fs.readFileSync(file);
  input.write("free", input.indexOf("ctts"));
  const config = input.indexOf("avcC", input.indexOf("moov")) + 4;
  const sps = config + 6, end = sps + 2 + input.readUInt16BE(sps);
  const duplicate = Buffer.from(input.subarray(sps,end));
  duplicate[5]++; // level_idc differs, all POC fields are intact.
  input[config+5]++;
  input = growBox(input, ["stsd","avc1","avcC"], duplicate, sps);
  const pps = end + duplicate.length + 1;
  const picture = Buffer.from(input.subarray(pps,pps + 2 + input.readUInt16BE(pps)));
  picture[3] ^= 32; // entropy_coding_mode_flag, original PPS follows it.
  input[pps-1]++;
  input = growBox(input, ["stsd","avc1","avcC"], picture, pps);
  const stts = input.indexOf("stts");
  assert.equal(input.readUInt32BE(stts+8), 1);
  input = growBox(input, ["stts"], Buffer.alloc(32), stts + 20);
  const stss = input.indexOf("stss"), edit = input.indexOf("elst");
  assert.equal(input.readUInt32BE(stss+16), 121);
  function join(frame) {
    const timing = [[1,500],[frame-2,1000],[1,3000],[1,500],[359-frame,1000]];
    input.writeUInt32BE(timing.length, stts+8);
    timing.flat().forEach((value,i) => input.writeUInt32BE(value,stts+12+i*4));
    input.writeUInt32BE(Math.round(361000/30), edit+12);
    input.writeUInt32BE(0, edit+16);
    fs.writeFileSync(file,input);
  }
  function rebuildFixture(write = false) {
    const fd = fs.openSync(file,"r"), dest = write ? fs.openSync(output,"wx+") : null;
    try { return rebuild(fd,dest); }
    finally { fs.closeSync(fd); if (write) fs.closeSync(dest); }
  }
  join(120);
  assert.equal(rebuildFixture(true).count,360);
  const repaired = fs.readFileSync(output);
  const start = input.indexOf("moov") - 4;
  assert.deepEqual(repaired.subarray(0,start),input.subarray(0,start));
  const frames = JSON.parse(execFileSync(process.env.FFPROBE_PATH || "ffprobe", [
    "-v","error","-select_streams","V:0","-show_entries","frame=pts","-of","json",output
  ], options)).frames;
  assert.equal(frames.length,360);
  for (let i=0; i<360; i++) {
    assert.equal(frames[i].pts,i*1000-(i>0?500:0)+(i>=120?2000:0)-(i>120?500:0));
  }
  join(100);
  assert.throws(() => rebuildFixture(), /帧时长变化/);
  input.writeUInt32BE(101,stss+16);
  join(100);
  assert.throws(() => rebuildFixture(), /IDR/);
  input.writeUInt32BE(121,stss+16);
  input[pps+3] ^= 16; // bottom_field_pic_order_in_frame_present_flag
  join(120);
  assert.throws(() => rebuildFixture(), /帧头不支持/);
  input[pps+3] ^= 16;
  input[sps+6] = 0; // corrupt the first SPS, never trust only the last one
  join(120);
  assert.throws(() => rebuildFixture(), /帧头不支持|SPS/);
});

test("keep original ticks for a short lead-in, reject sustained rate changes", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-ticks-"));
  const source = path.join(root, "intro.mp4"), repaired = path.join(root, "repaired.mp4");
  t.after(() => {
    for (const file of [source, repaired]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin","-v","error","-n","-f","lavfi","-i","testsrc2=size=96x64:rate=30000/1001:duration=22",
    "-vf","settb=1/30000,setpts='if(lt(N,8),N*1200,(N-8)*1001+9600)'","-vsync","vfr","-enc_time_base","1/30000",
    "-c:v","libx264","-threads","2","-bf","3","-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",source
  ], options);
  const input = fs.readFileSync(source);
  const stts = input.indexOf("stts"), elst = input.indexOf("elst"), ctts = input.indexOf("ctts");
  assert(stts > 0 && elst > 0 && ctts > 0);
  assert.equal(input.readUInt32BE(stts + 8), 2);
  const count = input.readUInt32BE(stts + 12) + input.readUInt32BE(stts + 20);
  input.write("free", ctts);
  function setIntro(n) {
    input.writeUInt32BE(n, stts + 12);
    input.writeUInt32BE(count - n, stts + 20);
    input.writeUInt32BE(Math.round((n * 1200 + (count - n) * 1001 - 1200) / 30), elst + 12);
    fs.writeFileSync(source, input);
  }
  for (const n of [1, 8]) {
    setIntro(n);
    const fd = fs.openSync(source, "r"), out = fs.openSync(repaired, "w+");
    try { assert.equal(rebuild(fd, out).count, count); }
    finally { fs.closeSync(fd); fs.closeSync(out); }
    const frames = JSON.parse(execFileSync(process.env.FFPROBE_PATH || "ffprobe", [
      "-v","error","-select_streams","V:0","-show_entries","frame=pts","-of","json",repaired
    ], options)).frames;
    assert.equal(frames.length, count - 1);
    for (let i = 1; i < count; i++) {
      assert.equal(frames[i - 1].pts, Math.min(i, n) * 1200 + Math.max(0, i - n) * 1001 - 1200);
    }
  }
  setIntro(120);
  const fd = fs.openSync(source, "r");
  try { assert.throws(() => rebuild(fd, null), /帧时长变化较大/); }
  finally { fs.closeSync(fd); }
});

test("an edit list can hide the first 120 packets without corrupting the file", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-edit-"));
  const source = path.join(dir, "source.mp4"), cut = path.join(dir, "cut.mp4");
  t.after(() => {
    for (const file of [source, cut]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const encode = args => execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-nostdin","-v","error","-n",...args],options);
  encode(["-f","lavfi","-i","testsrc2=size=96x64:rate=30:duration=30","-c:v","libx264","-threads","1",
    "-bf","0","-g","240","-sc_threshold","0",source]);
  encode(["-ss","5","-i",source,"-c","copy",cut]);
  const first = execFileSync(process.env.FFPROBE_PATH || "ffprobe",["-v","error","-read_intervals","%+#120",
    "-select_streams","V:0","-show_entries","frame=pts","-of","compact",cut],options);
  assert(!first.includes("frame|"));
  assert.match(run(0,cut).stdout,/抽样 未见异常/);
});

test("distinguish valid B-frames, missing composition offsets and a local timing error", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-pts-"));
  const subdir = path.join(root, "嵌套 目录");
  fs.mkdirSync(subdir);
  const good = path.join(root, "normal, B.MP4");
  const broken = path.join(subdir, "no offsets.m4v");
  const local = path.join(subdir, "local.mp4");
  const invalid = path.join(root, "empty.mp4");
  const report = path.join(root, "result.csv");
  t.after(() => {
    for (const file of [good, broken, local, invalid, report]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(subdir);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin", "-v", "error", "-n", "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=24:duration=25",
    "-c:v", "libx264", "-threads", "1", "-g", "48", "-bf", "3", "-x264-params",
    "b-adapt=0:b-pyramid=none:scenecut=0", "-movflags", "+faststart", good
  ], options);

  // Use the exact same coded pictures. Only change the synthetic MP4 sample table.
  const original = fs.readFileSync(good);
  const ctts = original.indexOf("ctts");
  assert(ctts > 0 && ctts < original.indexOf("mdat"));
  const noOffsets = Buffer.from(original);
  noOffsets.write("free", ctts);
  fs.writeFileSync(broken, noOffsets);

  // Delay one reference frame around 8s. The default windows miss it, --full must find it.
  const delayed = Buffer.from(original);
  let index = 0;
  for (let i = 0; i < delayed.readUInt32BE(ctts + 8); i++) {
    const entry = ctts + 12 + i * 8;
    const count = delayed.readUInt32BE(entry);
    if (index >= 192 && count === 1) {
      delayed.writeUInt32BE(10000, entry + 4);
      break;
    }
    index += count;
  }
  assert(index >= 192 && index < 240);
  fs.writeFileSync(local, delayed);
  fs.writeFileSync(invalid, "");

  run(1, "--csv", report, root, good);
  const csv = fs.readFileSync(report, "utf8");
  const rows = csv.trim().split(/\r?\n/).slice(1).map(line => line.slice(1, -1).split('","'));
  assert.equal(rows.length, 4, "duplicate roots should not repeat results");
  const byFile = file => rows.find(row => row[1] === file);
  assert.equal(byFile(good)[0], "未见异常");
  assert(Number(byFile(good)[6]) > 0, "control needs real B-frames");
  assert.equal(byFile(broken)[0], "PTS回退");
  assert(Number(byFile(broken)[8]) > 20);
  assert.equal(byFile(local)[0], "未见异常");
  assert.equal(byFile(invalid)[0], "失败");
  assert.match(run(0, "--full", local).stdout, /全片 PTS回退.*600 帧，回退 1 次/);
  assert.match(run(0, "--full", good).stdout, /全片 未见异常.*600 帧，回退 0 次/);
  run(1, "--csv", report, good);
  assert.equal(fs.readFileSync(report, "utf8"), csv, "never overwrite an earlier report");
  assert.deepEqual(fs.readFileSync(good), original);
  assert.deepEqual(fs.readFileSync(broken), noOffsets);
  assert.deepEqual(fs.readFileSync(local), delayed);
});
