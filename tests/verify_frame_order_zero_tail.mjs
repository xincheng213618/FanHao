import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { rebuild } from "../src/modules/fanhao/server/frame-order/mp4.js";
import { UnsupportedFrameOrder } from "../src/modules/fanhao/server/frame-order/picture-order.js";

test("diagnose only a confirmed all-zero media tail, without guessing or truncating frames", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-zero-tail-"));
  const file = path.join(root, "input.mp4");
  t.after(() => {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-v","error","-nostdin","-n","-f","lavfi","-i","testsrc2=size=320x180:rate=24:duration=15",
    "-c:v","libx264","-threads","1","-crf","14","-g","48","-bf","3",
    "-x264-params","b-adapt=0:b-pyramid=none:scenecut=0",file
  ], { windowsHide: true, timeout: 30_000 });
  // One contiguous video chunk. The trailing moov must not be mistaken for
  // the end of media data, and removing ctts must not change sample offsets.
  const input = fs.readFileSync(file);
  const mdat = input.indexOf("mdat") - 4, end = mdat + input.readUInt32BE(mdat);
  assert.equal(input.toString("ascii", end + 4, end + 8), "moov");
  input.write("free", input.indexOf("ctts", end));
  const stsz = input.indexOf("stsz", end), stco = input.indexOf("stco", end);
  assert.equal(input.readUInt32BE(stco + 8), 1);
  const count = input.readUInt32BE(stsz + 12), pos = [input.readUInt32BE(stco + 12)];
  for (let i = 0; i < count; i++) pos.push(pos[i] + input.readUInt32BE(stsz + 16 + 4*i));
  assert.equal(pos[count], end);
  const first = 48, length = end - pos[first];
  assert(length > 512 * 1024);

  function analyze(bytes, progress) {
    fs.writeFileSync(file, bytes);
    const fd = fs.openSync(file, "r");
    try { return rebuild(fd, null, progress); }
    finally { fs.closeSync(fd); }
  }
  function reject(bytes, message = /NAL 长度与 MP4 索引不符/) {
    assert.throws(() => analyze(bytes), error => {
      assert(error instanceof UnsupportedFrameOrder);
      assert.match(error.message, message);
      return true;
    });
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
  function blank(frame, extra = 0) {
    const bytes = Buffer.concat([input.subarray(0, end), Buffer.alloc(extra), input.subarray(end)]);
    bytes.writeUInt32BE(end + extra - mdat, mdat);
    return bytes.fill(0, pos[frame], end + extra);
  }
  assert.equal(analyze(input).count, count);
  reject(blank(first), new RegExp(`第 ${first+1} 帧起至媒体区末尾 ${length} 字节全零，原始媒体数据缺失，请补源`));
  reject(Buffer.from(input).fill(0, pos[first], pos[first]+4));
  reject(Buffer.from(input).fill(255, pos[first], pos[first]+4));
  reject(blank(first).fill(1, end-1, end));
  const lastThree = end - pos[count-3];
  assert(lastThree < 65536);
  reject(blank(count-3, 65535 - lastThree));
  reject(blank(count-3, 65536 - lastThree), /末尾 65536 字节全零/);
  reject(blank(count-2, 65536)); // too few samples despite a long zero tail
  reject(blank(first, 16 * 1024 ** 2 - length), /末尾 16777216 字节全零/);
  reject(blank(first, 16 * 1024 ** 2 - length + 1));
  assert.throws(() => analyze(blank(first), stage => {
    if (stage === "核对媒体尾段") throw new Error("cancelled");
  }), /cancelled/);
});

test("interleaved audio in a fast-start file must also be blank before declaring media loss", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fanhao-zero-audio-"));
  const source = path.join(root, "input.mp4"), temp = path.join(root, "copy.part");
  t.after(() => {
    for (const file of [source, temp]) if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  execFileSync(process.env.FFMPEG_PATH || "ffmpeg", [
    "-v","error","-nostdin","-n","-f","lavfi","-i","testsrc2=size=160x96:rate=24:duration=8",
    "-f","lavfi","-i","sine=duration=8","-c:a","aac","-c:v","libx264","-threads","1","-g","48",
    "-bf","3","-x264-params","b-adapt=0:b-pyramid=none:scenecut=0","-movflags","+faststart",source
  ], { windowsHide: true, timeout: 30_000 });
  const bytes = fs.readFileSync(source);
  bytes.write("free", bytes.indexOf("ctts"));
  const video = bytes.indexOf("stco"), audio = bytes.indexOf("stco", video + 4);
  assert(video > 0 && video < audio && audio < bytes.indexOf("mdat"));
  assert(bytes.readUInt32BE(video + 8) > 20);
  const start = bytes.readUInt32BE(video + 12 + 20*4);
  const lastAudio = bytes.readUInt32BE(audio + 8 + bytes.readUInt32BE(audio + 8)*4);
  assert(lastAudio > start && bytes.length - start > 65536);
  bytes.fill(0, start);
  function reject(expected) {
    fs.writeFileSync(source, bytes);
    const fd = fs.openSync(source, "r"), output = fs.openSync(temp, "w+");
    try {
      assert.throws(() => rebuild(fd, output), error => error instanceof UnsupportedFrameOrder && expected.test(error.message));
    } finally {
      fs.closeSync(output);
      fs.closeSync(fd);
    }
    assert.deepEqual(fs.readFileSync(source), bytes);
  }
  reject(/数据缺失，请补源/);
  bytes[lastAudio] = 1;
  reject(/NAL 长度与 MP4 索引不符/);
});
