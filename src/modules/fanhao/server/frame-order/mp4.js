import fs from "node:fs";
import { createHash } from "node:crypto";
import { avcClockEvidence, pictureOrder, UnsupportedFrameOrder } from "./picture-order.js";
import { recoverClock } from "./recovered-clock.js";

export const MEDIA_HASH_MISMATCH = "副本校验失败：媒体数据 SHA-256 不一致";
export const UNSUPPORTED_SEGMENT_TIMING = "帧时长变化较大，无法确认是独立片段的边界";

function check(value, message = "MP4 索引不完整或超出支持范围") {
  if (!value) throw new Error(message);
  return value;
}

function read(fd, pos, size) {
  const bytes = Buffer.allocUnsafe(size);
  let n = 0;
  while (n < size) n += check(fs.readSync(fd, bytes, n, size - n, pos + n), "文件读取不完整");
  return bytes;
}

function boxes(bytes, start = 0, end = bytes.length) {
  const items = [];
  while (start < end) {
    const size = bytes.readUInt32BE(start);
    check(size >= 8 && size <= end - start && items.length < 20000);
    items.push({ start, end: start + size, type: bytes.toString("latin1", start + 4, start + 8) });
    start += size;
  }
  return items;
}

function index(fd, skim = false) {
  const size = fs.fstatSync(fd).size;
  let movie, data;
  for (let p = 0; p < size;) {
    const header = read(fd, p, Math.min(16, size - p));
    const type = header.toString("latin1", 4, 8);
    const len = header.readUInt32BE();
    const length = len === 1 ? Number(header.readBigUInt64BE(8)) : len;
    check(length >= 8 && p + length <= size && !["moof", "mfra", "sidx"].includes(type), "不支持分片或不完整的 MP4");
    if (type === "moov") {
      check(!movie && len > 8 && length <= 192 * 1024 ** 2);
      movie = { pos: p, length };
    }
    if (type === "mdat") {
      check(!data, "暂不支持多个媒体数据区");
      data = { start: p + (len === 1 ? 16 : 8), end: p + length };
    }
    p += length;
  }
  check(movie && data);
  // On a large library, avoid loading megabytes of sample tables per file
  // to answer only the dimensions, codec and presence of a ctts box.
  const bytes = skim ? null : read(fd, movie.pos, movie.length);
  let cache, from;
  function range(p, n) {
    check(p >= 0 && n >= 0 && p + n <= movie.length);
    if (bytes) return bytes.subarray(p, p + n);
    if (!cache || p < from || p + n > from + cache.length) {
      from = p;
      cache = read(fd, movie.pos + p, Math.min(movie.length - p, Math.max(8192, n)));
    }
    return cache.subarray(p - from, p - from + n);
  }
  function children(node) {
    if (node.children) return node.children;
    const list = [];
    for (let start = node.start + 8; start < node.end;) {
      const header = range(start, 8);
      const end = start + header.readUInt32BE();
      check(end >= start + 8 && end <= node.end && list.length < 20000);
      list.push({ start, end, type: header.toString("latin1", 4, 8) });
      start = end;
    }
    return node.children = list;
  }
  const child = (node, name) => check(children(node).find(b => b.type === name));
  const moov = { start: 0, end: movie.length };
  const videos = children(moov).filter(b => {
    if (b.type !== "trak") return false;
    const start = child(child(b, "mdia"), "hdlr").start;
    return range(start + 16, 4).toString("ascii") === "vide";
  });
  check(videos.length === 1 && !children(moov).some(x => x.type === "mvex"), "需要单视频轨的非分片 MP4");
  const trak = videos[0], mdia = child(trak, "mdia"), minf = child(mdia, "minf"), stbl = child(minf, "stbl");
  function table(b) {
    const length = b.end - b.start;
    if (!skim || b.type === "stsd") return range(b.start, length);
    if (b.type !== "stsz" && b.type !== "stts") return true;
    // A cached skip can be reconsidered from the timing runs and sample
    // count alone. Use the same bounded moov window as a normal quick scan.
    return { length, readUInt32BE(offset) {
      check(offset >= 0 && offset + 4 <= length);
      return range(b.start + offset, 4).readUInt32BE();
    } };
  }
  const tables = Object.fromEntries(children(stbl).map(b => [b.type, table(b)]));
  const entry = boxes(tables.stsd, 16);
  check(entry.length === 1);
  const { type: codec, start } = entry[0];
  const width = tables.stsd.readUInt16BE(start + 32), height = tables.stsd.readUInt16BE(start + 34);
  function scale(node) {
    const head = range(node.start, 32);
    return check(head.readUInt32BE(head[8] === 1 ? 28 : 20));
  }
  return { ...movie, bytes, data, size, width, height, codec, tables, chain: [moov, trak, mdia, minf, stbl],
    movieScale: scale(child(moov, "mvhd")), mediaScale: scale(child(mdia, "mdhd")),
    edit: children(trak).find(b => b.type === "edts"), insert: stbl.end };
}

export function describe(file) {
  const fd = fs.openSync(file, "r");
  try {
    const { width, height, codec, tables, edit } = index(fd, true);
    const reason = tables.ctts ? "已有显示偏移表" : !["avc1", "hvc1", "hev1"].includes(codec) ? "编码不支持" :
      !edit ? "缺少编辑表" : "";
    return { width, height, codec, reason };
  } finally { fs.closeSync(fd); }
}

// Concatenated CFR segments sometimes carry a gap on the last sample and
// a shortened first sample. Keep both durations verbatim. The MP4 sync
// sample must also be an actual IDR with no reordering across the join.
function segmentStarts(stts, stss, count) {
  function requireSegment(ok) {
    if (!ok) throw new UnsupportedFrameOrder(UNSUPPORTED_SEGMENT_TIMING);
  }
  const runs = stts.readUInt32BE(12);
  requireSegment(stss && count >= 120 && runs <= 256);
  let longest = 0, normal;
  for (let i = 0; i < runs; i++) {
    const run = stts.readUInt32BE(16 + 8*i);
    if (run > longest) {
      longest = run;
      normal = stts.readUInt32BE(20 + 8*i);
    }
  }
  const sync = new Set(), required = new Set();
  const keys = stss.readUInt32BE(12);
  requireSegment(keys <= count && stss.length === 16 + keys * 4);
  for (let i = 0; i < keys; i++) sync.add(stss.readUInt32BE(16 + 4*i) - 1);
  for (let i = 0, frame = 0; i < runs; i++) {
    const run = stts.readUInt32BE(16 + 8*i), delta = stts.readUInt32BE(20 + 8*i);
    if (delta !== normal && frame !== count - 1) {
      requireSegment(run === 1);
      if (sync.has(frame) && delta >= normal / 8 && delta <= normal * 1.5) required.add(frame);
      else if (sync.has(frame + 1) && delta > normal && delta <= normal * 8) required.add(frame + 1);
      else requireSegment(false);
    }
    frame += run;
  }
  requireSegment(required.size && required.size <= Math.ceil(count / 120));
  return required;
}

// Re-read the entire suspect suffix from the source, independent of the copy
// cache. A short patch of zeros or a single bad length is not proof of loss.
function zeroMediaTail(fd, start, end, progress) {
  const zeros = Buffer.alloc(512 * 1024);
  for (let pos = start; pos < end; pos += zeros.length) {
    progress("核对媒体尾段", pos - start, end - start);
    const size = Math.min(zeros.length, end - pos);
    if (!read(fd, pos, size).equals(zeros.subarray(0, size))) return false;
  }
  return true;
}

// A short 25 fps opening before a 29.97 fps programme can alternate between
// adjacent ticks. Try only whole stts runs ending within the first 16 frames.
// A short run at the start of the main programme may be among the candidates.
function uniformLeadRuns(lead, min, max) {
  if (max - min > 1) return -1;
  if (!lead.length) return 0;
  // Prefer the shortest match. A single leading run was already supported,
  // so only a match requiring multiple runs invalidates an old timing skip.
  let low = Infinity, high = 0;
  for (let i = 0; i < lead.length; i++) {
    low = Math.min(low, lead[i]);
    high = Math.max(high, lead[i]);
    if (high - low > 1) break;
    const rest = lead.slice(i + 1);
    const bodyMin = Math.min(min, ...rest), bodyMax = Math.max(max, ...rest);
    if (bodyMax - bodyMin <= 1 && low >= bodyMin * 0.8 && high <= bodyMax * 1.25) return i + 1;
  }
  return -1;
}

function sampleCount(stsz) {
  const count = stsz.readUInt32BE(16);
  check(count > 1 && count <= 4_000_000 && stsz.readUInt32BE(12) === 0 && stsz.length === 20 + count * 4);
  return count;
}

function sampleTimes(stts, count, ticks) {
  const runs = stts.readUInt32BE(12), lead = [];
  check(runs > 0 && runs <= count && stts.length === 16 + 8*runs);
  let n = 0, time = 0, min = Infinity, max = 0;
  for (let i = 0; i < runs; i++) {
    const run = stts.readUInt32BE(16 + 8*i), delta = stts.readUInt32BE(20 + 8*i);
    check(run > 0 && n + run <= count && delta > 0);
    // A shortened final sample does not change any picture's start time.
    if (n + run <= 16 && count >= 120) lead.push(delta);
    else if (n < count - 1) { min = Math.min(min, delta); max = Math.max(max, delta); }
    if (ticks) {
      for (let j = 0; j < run; j++) { ticks[n++] = time; time += delta; }
    } else {
      n += run;
      if (max - min > 1 || (n > 16 && lead.length < 2)) return { leadRuns: -1 };
    }
  }
  check(n === count && max > 0);
  return { time, leadRuns: uniformLeadRuns(lead, min, max) };
}

export function hasNewShortLead(file) {
  const fd = fs.openSync(file, "r");
  try {
    const { tables, codec, edit } = index(fd, true);
    if (tables.ctts || !edit || !["avc1", "hvc1", "hev1"].includes(codec)) return false;
    return sampleTimes(tables.stts, sampleCount(tables.stsz)).leadRuns > 1;
  } catch (error) {
    if (error.code) throw error;
    return false;
  } finally { fs.closeSync(fd); }
}

// For an interrupted clock require an independent audio jump at each video
// restart. Other audio arrangements do not qualify for this recovery path.
function audioClock(meta) {
  const { bytes, chain:[moov, video] } = meta;
  const child = (b, type) => check(boxes(bytes, b.start + 8, b.end).find(x => x.type === type));
  const tracks = moov.children.filter(b => b.type === "trak" && b !== video);
  check(tracks.length === 1);
  const mdia = child(tracks[0], "mdia"), handler = child(mdia, "hdlr").start;
  check(bytes.toString("ascii", handler + 16, handler + 20) === "soun");
  const mdhd = child(mdia, "mdhd").start;
  check(bytes[mdhd+8] === 0);
  const scale = check(bytes.readUInt32BE(mdhd + 20));
  const stbl = child(child(mdia, "minf"), "stbl");
  const ts = child(stbl, "stts"), sizes = child(stbl, "stsz");
  const count = bytes.readUInt32BE(ts.start + 12);
  check(count > 0 && ts.end === ts.start + 16 + count * 8);
  const gaps = [];
  let sum = 0, samples = 0;
  for (let p = ts.start + 16; p < ts.end; p += 8) {
    const n = check(bytes.readUInt32BE(p)), d = check(bytes.readUInt32BE(p+4));
    samples += n;
    const next = sum + n*d;
    check(Number.isSafeInteger(next));
    if (d > scale / 4) gaps.push({start:sum / scale,end:next / scale});
    sum = next;
  }
  check(sum === bytes.readUInt32BE(mdhd + 24) && sizes.end >= sizes.start + 20 &&
    samples === bytes.readUInt32BE(sizes.start + 16));
  if (gaps.length) {
    const elst = child(child(tracks[0], "edts"), "elst").start;
    check(bytes[elst+8] === 0 && bytes.readUInt32BE(elst+12) === 1 &&
      bytes.readInt32BE(elst+20) === 0 && bytes.readUInt32BE(elst+24) === 65536);
  }
  return { gaps, samples };
}

function clockEvidence(meta, config, count, el, entries, time, ticks) {
  const { tables:{stss}, mediaScale, movieScale, bytes, chain:[,track,mdia] } = meta;
  const tkhd = check(track.children.find(b => b.type === "tkhd")).start;
  const mdhd = check(mdia.children.find(b => b.type === "mdhd")).start;
  const duration = bytes.readUInt32BE(el + 16);
  const end = duration * mediaScale / movieScale;
  const delay = bytes.readInt32BE(el + 20);
  if (meta.codec !== "avc1" || entries !== 1 || !stss || bytes[tkhd+8] || bytes[mdhd+8] ||
      movieScale !== 1000 || !Number.isSafeInteger(end) || count < 120 ||
      !((mediaScale === 90000 && ticks[1] === delay) || (ticks[1] === 1 && delay === 0))) {
    throw new UnsupportedFrameOrder(UNSUPPORTED_SEGMENT_TIMING);
  }
  const trackDuration = bytes.readUInt32BE(tkhd+28), mdDuration = bytes.readUInt32BE(mdhd+24);
  check((trackDuration === duration && mdDuration === end) ||
    ((trackDuration - duration) * mediaScale === delay * movieScale && mdDuration === end + delay));
  const keyCount = stss.readUInt32BE(12), keys = new Set();
  check(keyCount > 1 && keyCount <= count && stss.length === 16 + keyCount * 4);
  for (let i = 0, previous = -1; i < keyCount; i++) {
    const key = stss.readUInt32BE(16 + i * 4) - 1;
    check(key > previous && key < count);
    keys.add(key);
    previous = key;
  }
  const evidence = avcClockEvidence(config,count,mediaScale,keys);
  const {gaps:audioGaps,samples:audioSamples} = audioClock(meta);
  return { observe:evidence.observe, mdhd, audioSamples,
    finish:() => recoverClock({ ...evidence, total:time, delay, ticks, end, scale:mediaScale, audioGaps }) };
}

function runsTable(type, values, shift = 0) {
  const table = Buffer.alloc(16 + 8*values.length);
  table.write(type, 4);
  let entries = 0;
  for (let i = 0; i < values.length;) {
    const first = i++;
    while (i < values.length && values[first] === values[i]) i++;
    table.writeUInt32BE(i - first, 16 + 8*entries);
    table.writeUInt32BE(values[first] + shift, 20 + 8*entries++);
  }
  const len = 16 + 8*entries;
  table.writeUInt32BE(len);
  table.writeUInt32BE(entries, 12);
  return table.subarray(0,len);
}

function timing(meta, fd, progress, recoverTiming = false) {
  const { tables: { stts, stsc, stsz, stsd, co64, stco, ctts }, codec, edit, bytes } = meta;
  check(!ctts && edit && ["avc1", "hvc1", "hev1"].includes(codec), "仅支持缺失显示偏移表的 AVC / HEVC 文件");
  const edits = boxes(bytes, edit.start + 8, edit.end);
  const base = edits[0]?.start;
  const entries = bytes.readUInt32BE(base + 12);
  // Keep an initial empty edit (track delay) byte-for-byte.
  const el = base + (entries === 2 ? 12 : 0);
  check(edits.length === 1 && edits[0].type === "elst" && edits[0].end === el + 28 &&
    (entries === 1 || (entries === 2 && bytes.readInt32BE(base + 20) === -1)) &&
    bytes[base + 8] === 0 && bytes.readInt32BE(el + 20) >= 0 &&
    bytes.readUInt32BE(el + 24) === 65536, "不支持多段或变速编辑表");
  const config = check(boxes(stsd, 16 + 86).find(b => b.type === (codec === "avc1" ? "avcC" : "hvcC")));
  const count = sampleCount(stsz);
  const parameters = stsd.subarray(config.start + 8, config.end);
  const order = pictureOrder(codec, parameters, count);
  const ticks = new Float64Array(count);
  const { time, leadRuns } = sampleTimes(stts, count, ticks);
  let boundaries, evidence;
  if (leadRuns < 0) {
    try { boundaries = segmentStarts(stts, meta.tables.stss, count); }
    catch (error) {
      if (!recoverTiming || !(error instanceof UnsupportedFrameOrder)) throw error;
      evidence = clockEvidence(meta,parameters,count,el,entries,time,ticks);
    }
  }
  // A full-length edit can already include decoder delay left by a missing
  // ctts. Restore it once. Keep an actual cut only if its duration agrees.
  const unit = meta.mediaScale / meta.movieScale;
  const cut = time - bytes.readUInt32BE(el + 16) * unit;
  const mediaTime = bytes.readInt32BE(el + 20);
  const trim = Math.abs(cut) <= unit ? 0 : mediaTime;
  if (!evidence) check(Math.abs(cut - trim) <= unit + 1, "编辑表与视频时长不符");
  const chunks = co64 || stco, chunkCount = chunks.readUInt32BE(12);
  const runs = stsc.readUInt32BE(12);
  check(runs > 0 && stsc.readUInt32BE(16) === 1 && chunkCount <= count);
  return readRange => {
    let offsets = evidence ? null : new Int32Array(count);
    let frame = 0, run = 0, prev = meta.data.start, shift = 0, moved = 0;
    let suspect;
    for (let i = 1; i <= chunkCount; i++) {
      if (run + 1 < runs && stsc.readUInt32BE(16 + 12*(run + 1)) === i) run++;
      const samples = stsc.readUInt32BE(20 + 12*run);
      check(samples > 0 && stsc.readUInt32BE(24 + 12*run) === 1);
      let pos = co64 ? Number(chunks.readBigUInt64BE(16 + 8*(i-1))) : chunks.readUInt32BE(16 + 4*(i-1));
      check(pos >= prev && frame + samples <= count);
      for (let j = 0; j < samples; j++, frame++) {
        const size = stsz.readUInt32BE(20 + frame * 4);
        check(size > 0 && pos + size <= meta.data.end);
        const start = pos;
        pos += size;
        // Keep checking the sample/chunk map after a zero prefix. Never
        // generate a partial timing table or infer the missing pictures.
        if (suspect) continue;
        if (evidence) {
          evidence.observe(frame,start,size,readRange);
          continue;
        }
        let display;
        try {
          display = order(frame, start, size, readRange, boundaries?.has(frame));
        } catch (error) {
          const length = meta.data.end - start;
          if (!error.zeroFirstNal || count - frame < 3 || length < 64 * 1024 || length > 16 * 1024 ** 2) throw error;
          suspect = { frame, start, length, error };
          continue;
        }
        const delta = ticks[display] - ticks[frame];
        check(Math.abs(delta) < 0x40000000);
        if (delta) moved++;
        offsets[frame] = delta;
        shift = Math.max(shift, -delta);
      }
      prev = pos;
    }
    if (suspect) {
      if (frame !== count || run + 1 !== runs || !zeroMediaTail(fd, suspect.start, meta.data.end, progress)) throw suspect.error;
      throw new UnsupportedFrameOrder(`第 ${suspect.frame + 1} 帧起至媒体区末尾 ${suspect.length} 字节全零，原始媒体数据缺失，请补源`);
    }
    check(frame === count);
    const updated = Buffer.from(bytes);
    let replacement, info, timeline;
    if (evidence) {
      const recovered = evidence.finish();
      ({offsets,shift,moved,info} = recovered);
      timeline = new Float64Array(count);
      for (let i = 1; i < count; ++i) timeline[i] = timeline[i-1] + recovered.durations[i-1];
      if (info.kind !== "short-start") {
        replacement = runsTable("stts", recovered.durations);
        updated.writeUInt32BE(recovered.end, evidence.mdhd + 24);
      }
    }
    check(shift > 0, "未证实存在需要重排的帧");
    const table = runsTable("ctts",offsets,shift);
    updated.writeInt32BE((evidence ? 0 : trim) + shift, el + 20);
    const growth = table.length + (replacement ? replacement.length - stts.length : 0);
    for (const box of meta.chain) updated.writeUInt32BE(box.end - box.start + growth, box.start);
    const at = stts.byteOffset - bytes.byteOffset;
    const before = replacement ? [updated.subarray(0,at),replacement,updated.subarray(at+stts.length,meta.insert)]
      : [updated.subarray(0,meta.insert)];
    const movie = Buffer.concat([...before,table,updated.subarray(meta.insert)]);
    return { movie, count, moved, offsets, shift, ...(info ? {clock:info,timeline,audioSamples:evidence.audioSamples} : {}) };
  };
}

const blockSize = 4 * 1024 ** 2;
const flushInterval = 32 * 1024 ** 2;
const sourceIndexMismatch = "原片复核失败：两次读取的 MP4 索引不一致，请检查存储或连接";
const sourceMediaMismatch = "原片复核失败：两次读取的媒体数据 SHA-256 不一致，请检查存储或连接";

// Limit outstanding writes for replacements and copy retries. The final
// media hash, index verification and independent source reread still apply.
function write(fd,bytes,pos,segmented) {
  for (let n = 0; n < bytes.length;) {
    const remaining = bytes.length - n;
    const length = segmented ? Math.min(remaining,1024 ** 2,flushInterval - (pos+n) % flushInterval) : remaining;
    n += check(fs.writeSync(fd,bytes,n,length,pos+n));
    if (segmented && (pos+n) % flushInterval === 0) fs.fsyncSync(fd);
  }
}

// Only for a newly created, unpublished descriptor. Check each flushed
// segment against the bytes read during reconstruction. A bad block may be
// written once more only if a second source read agrees exactly. A published
// link or a handle reopened for final verification is never written here.
function checkSegment(source,output,meta,end,blocks,onDifference) {
  for (const {pos,expected} of blocks) {
    const actual = read(output,pos,expected.length);
    if (expected.equals(actual)) continue;
    onDifference?.("staged",pos);
    const again = sourceBlock(source,pos,end,meta);
    check(again.equals(expected),sourceMediaMismatch);
    write(output,again,pos,true);
    fs.fsyncSync(output);
    check(read(output,pos,expected.length).equals(expected),MEDIA_HASH_MISMATCH);
  }
  blocks.length = 0;
}

// Compare the unmodified moov with the exact bytes used to build the new
// index. For a front moov this costs no extra pass, even across a block edge.
function sourceBlock(fd, pos, end, meta) {
  const block = read(fd, pos, Math.min(blockSize, end - pos));
  const first = Math.max(pos, meta.pos), last = Math.min(pos + block.length, meta.pos + meta.length);
  if (first < last) {
    check(block.subarray(first - pos, last - pos).equals(meta.bytes.subarray(first - meta.pos, last - meta.pos)), sourceIndexMismatch);
    const offset = meta.pos + 4 - pos;
    if (offset < block.length && offset + 4 > 0) {
      Buffer.from("free").copy(block, Math.max(0, offset), Math.max(0, -offset));
    }
  }
  return block;
}

function verifyIndex(fd, pos, expected, message) {
  for (let n = 0; n < expected.length; n += blockSize) {
    const part = expected.subarray(n, n + blockSize);
    check(read(fd, pos + n, part.length).equals(part), message);
  }
}

// Replace a trailing moov directly. Only leave a free box when removing the
// old moov would shift existing media chunks (e.g. a fast-start file).
// The worker owns the handles. It can reopen them read-only after fsync and
// request a second source read before replacement. A published link left by
// a crash is always checked in place, with no writes to that file.
export function rebuild(fd, output, progress = () => {}, { reopen, verifyOnly = false, segmented = false, onDifference, recoverTiming = false } = {}) {
  const meta = index(fd), calculate = timing(meta, fd, progress, recoverTiming);
  const copyEnd = meta.pos + meta.length === meta.size ? meta.pos : meta.size;
  check(copyEnd >= meta.data.end);
  const digest = createHash("sha256");
  const checkpoints = [], staged = [];
  const readBack = segmented && !verifyOnly && output !== null;
  let pos = 0, cache = Buffer.alloc(0);
  function advance() {
    progress(segmented ? "分段写入修复副本" : "重建帧序", pos, copyEnd);
    cache = sourceBlock(fd, pos, copyEnd, meta);
    if (output !== null) {
      digest.update(cache);
      if (onDifference) checkpoints.push(digest.copy().digest());
      if (!verifyOnly) write(output, cache, pos, segmented);
      if (readBack) {
        staged.push({pos,expected:cache});
        if ((pos+cache.length) % flushInterval === 0) checkSegment(fd,output,meta,copyEnd,staged,onDifference);
      }
    }
    pos += cache.length;
  }
  const result = calculate((start, length) => {
    while (pos <= start) advance();
    const local = start - pos + cache.length;
    if (local < 0 || start + length > pos) return read(fd, start, length);
    return cache.subarray(local, local + length);
  });
  if (output === null) return result;
  while (pos < copyEnd) advance();
  if (!verifyOnly) {
    write(output, result.movie, copyEnd, segmented);
    fs.fsyncSync(output);
    if (staged.length) checkSegment(fd,output,meta,copyEnd,staged,onDifference);
  }
  const { output: copy, source } = reopen ? reopen() : { output };
  const expected = digest.digest("hex");
  const actual = createHash("sha256");
  let firstDifference = -1;
  for (let n = 0; n < pos;) {
    progress("核对副本", n, pos);
    const block = read(copy, n, Math.min(blockSize, pos - n));
    actual.update(block);
    if (onDifference && firstDifference < 0 && !actual.copy().digest().equals(checkpoints[n / blockSize])) {
      firstDifference = n;
      onDifference("reopened",n);
    }
    n += block.length;
  }
  check(expected === actual.digest("hex") && firstDifference < 0, MEDIA_HASH_MISMATCH);
  verifyIndex(copy, pos, result.movie, "副本校验失败：写入的索引不一致");
  check(fs.fstatSync(copy).size === pos + result.movie.length, "副本校验失败：文件长度不一致");
  if (source !== undefined) {
    check(fs.fstatSync(source).size === meta.size, "原片复核失败：文件长度已变化");
    const reread = createHash("sha256");
    for (let n = 0; n < copyEnd;) {
      progress("复核原片", n, copyEnd);
      const block = sourceBlock(source, n, copyEnd, meta);
      reread.update(block);
      n += block.length;
    }
    check(expected === reread.digest("hex"), sourceMediaMismatch);
    if (copyEnd === meta.pos) verifyIndex(source, meta.pos, meta.bytes, sourceIndexMismatch);
  }
  const {count,moved,clock,timeline,audioSamples} = result;
  return { count, moved, ...(clock ? {clock,timeline,audioSamples} : {}) };
}
