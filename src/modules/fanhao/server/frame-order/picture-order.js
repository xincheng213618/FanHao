// Restricted progressive streams only. Never try to infer ordering from a repeating
// B-frame pattern. Every decoded picture must map to a unique adjacent display slot.
export class UnsupportedFrameOrder extends Error {}

function check(ok, reason = "帧头不支持，无法安全重建") {
  if (!ok) throw new UnsupportedFrameOrder(reason);
}

function bits(nal) {
  const bytes = [];
  for (let i = 0; i < nal.length; i++) {
    if (nal[i] === 3 && nal[i-1] === 0 && nal[i-2] === 0) continue;
    bytes.push(nal[i]);
  }
  let offset = 0;
  function read(n = 1) {
    check(offset + n <= bytes.length * 8);
    let result = 0;
    while (n--) {
      result = (result << 1) | ((bytes[offset >> 3] >> (7 - offset % 8)) & 1);
      offset++;
    }
    return result;
  }
  function ue() {
    let zeros = 0;
    while (!read()) check(++zeros < 24);
    return 2 ** zeros - 1 + read(zeros);
  }
  return { read, ue };
}

// Level, VUI timing and quantisation can differ across parameter sets.
// Require a single unambiguous layout for reading every slice's POC.
function avcSequence(nal, clock = false) {
  check((nal[0] & 0x9f) === 7);
  const { read, ue } = bits(nal.subarray(1));
  const profile = read(8);
  read(16);
  const spsId = ue();
  check(spsId <= 31 && [66, 77, 88, 100, 110].includes(profile));
  let luma = 0, chroma = 0;
  if (profile >= 100) {
    check(ue() === 1);
    luma = ue(); chroma = ue(); read();
    check(!read()); // custom scaling matrices
  }
  const frameBits = ue() + 4;
  check(ue() === 0); // pic_order_cnt_type
  const length = ue() + 4;
  ue(); read();
  const width = ue(), height = ue();
  check(frameBits <= 16 && length <= 16 && read() === 1, "不支持隔行视频或异常帧序位宽");
  const result = { spsId, profile, luma, chroma, frameBits, length, width, height };
  if (clock) {
    read(); // direct_8x8_inference_flag
    if (read()) { ue(); ue(); ue(); ue(); }
    check(read(), "缺少编码时钟信息");
    if (read() && read(8) === 255) { read(16); read(16); }
    if (read()) read();
    if (read()) {
      read(4);
      if (read()) read(24);
    }
    if (read()) { ue(); ue(); }
    check(read(), "缺少编码时钟信息");
    result.tick = read(32) >>> 0;
    result.rate = read(32) >>> 0;
    check(result.tick > 0 && result.rate > 0);
  }
  return result;
}

function avc(config, clock = false) {
  let pos = 6, sequence, id;
  let initialSps, initialPps;
  function validateSequence(nal) {
    if (clock) {
      initialSps ??= nal;
      check(initialSps.equals(nal), "不支持中途更换编码时钟");
    }
    const next = avcSequence(nal, clock);
    sequence ??= next;
    check(Object.keys(sequence).every(key => sequence[key] === next[key]), "SPS 帧序参数冲突，无法安全重建");
  }
  function pictureParameter(nal) {
    check((nal[0] & 0x9f) === 8);
    if (clock) {
      // The RBSP stop bit ends in a non-zero byte. An avcC record may
      // retain trailing_zero_8bits absent from the in-band copy.
      while (nal.length > 1 && nal.at(-1) === 0) nal = nal.subarray(0,-1);
      initialPps ??= nal;
      check(initialPps.equals(nal), "不支持中途更换图像参数");
    }
    const pps = bits(nal.subarray(1));
    const next = pps.ue();
    id ??= next;
    check(next <= 255 && next === id && pps.ue() === sequence.spsId, "PPS 引用不一致，无法安全重建");
    pps.read();
    check(!pps.read() && !pps.ue());
  }
  function parameters(count, validate) {
    check(count > 0);
    for (let i = 0; i < count; i++) {
      const size = config.readUInt16BE(pos);
      pos += 2;
      check(size > 1 && pos + size <= config.length);
      validate(config.subarray(pos, pos + size));
      pos += size;
    }
  }
  parameters(config[5] & 31, validateSequence);
  parameters(config[pos++], pictureParameter);
  const { length, frameBits } = sequence;
  return { length, prefix: (config[4] & 3) + 1, step: 2, sequence, parse(nal) {
    check(!(nal[0] & 128));
    const type = nal[0] & 31;
    if ([6, 9, 12].includes(type)) return;
    if (type === 7 || type === 8) {
      if (type === 7) validateSequence(nal);
      else pictureParameter(nal);
      return;
    }
    check(type === 1 || (type === 5 && (nal[0] & 96)));
    const slice = bits(nal.subarray(1));
    check(slice.ue() === 0);
    const kind = slice.ue();
    if (clock) check(kind <= 9 && kind % 5 <= 2 && (type !== 5 || kind % 5 === 2));
    check(slice.ue() === id);
    slice.read(frameBits);
    if (type === 5) slice.ue();
    return { lsb: slice.read(length), reset: type === 5, ref: !!(nal[0] & 96), kind: kind % 5 };
  } };
}

function hevc(config) {
  const params = new Map();
  let p = 23;
  for (let i = 0; i < config[22]; i++) {
    const type = config[p++] & 63;
    const count = config.readUInt16BE(p);
    p += 2;
    for (let j = 0; j < count; j++) {
      const size = config.readUInt16BE(p);
      if (type >= 32 && type <= 34) {
        const nal = config.subarray(p + 2, p + 2 + size);
        check(size >= 3 && nal.length === size && ((nal[0] >> 1) & 63) === type);
        check(!params.has(type) || params.get(type).equals(nal));
        params.set(type, nal);
      }
      p += 2 + size;
    }
  }
  check(params.has(33) && params.has(34));
  const { read, ue } = bits(params.get(33).subarray(2));
  read(4);
  const layers = read(3);
  read();
  read(96);
  const flags = Array.from({ length: layers }, () => [read(), read()]);
  if (layers) read(2 * (8 - layers));
  for (const [profile, level] of flags) {
    if (profile) read(88);
    if (level) read(8);
  }
  const sps = ue();
  check(ue() === 1);
  ue(); ue();
  if (read()) { ue(); ue(); ue(); ue(); }
  ue(); ue();
  const length = ue() + 4;
  const pps = bits(params.get(34).subarray(2));
  const id = pps.ue();
  check(pps.ue() === sps);
  pps.read();
  check(!pps.read());
  const extra = pps.read(3);
  return { length, prefix: (config[21] & 3) + 1, step: 1, parse(nal, size, readFull) {
    const type = (nal[0] >> 1) & 63;
    if ([35, 38, 39, 40].includes(type)) return;
    if (type >= 32 && type <= 34) {
      const expected = params.get(type);
      check(expected?.length === size && expected.equals(nal.length === size ? nal : readFull()),
        "HEVC 帧内参数与索引不符，无法安全重建");
      return;
    }
    check((type <= 9 || [19, 20, 21].includes(type)) && !(nal[0] & 1) && !(nal[1] & 248));
    const slice = bits(nal.subarray(2));
    check(slice.read());
    if (type >= 16) slice.read();
    check(slice.ue() === id);
    slice.read(extra);
    slice.ue();
    const reset = type === 19 || type === 20;
    return { reset, lsb: reset ? 0 : slice.read(length), ref: (nal[1] & 7) === 1 && ![0, 2, 4, 6, 7, 8, 9].includes(type) };
  } };
}

// Strict, opt-in evidence for the separate reference-clock verifier. Keep the
// regular display-slot check below independent. Here POC is local to each IDR
// and an interrupted sequence is NOT assumed to be a complete permutation.
export function avcClockEvidence(config, count, mediaScale, keys) {
  const { length, prefix, parse, sequence } = avc(config, true);
  const period = 2 * mediaScale * sequence.tick / sequence.rate;
  check(Number.isSafeInteger(2 * mediaScale * sequence.tick) && period > 0 && Number.isSafeInteger(2 * period));
  const modulus = 2 ** length, display = new Int32Array(count), types = new Uint8Array(count);
  let base = 0, prevLsb = 0, prevMsb = 0;
  function observe(i, position, size, read) {
    const end = position + size;
    let frame;
    while (position < end) {
      check(position + prefix < end);
      const data = read(position, Math.min(end - position, prefix + 40));
      const n = data.readUIntBE(0, prefix);
      check(n > 0 && position + prefix + n <= end, "帧序复核发现损坏的 NAL 长度");
      const type = data[prefix] & 31;
      if (type === 7 || type === 8) check(n <= 4096);
      const nal = (type === 7 || type === 8) && n > 40 ? read(position + prefix, n) : data.subarray(prefix, prefix + n);
      const decoded = parse(nal);
      if (decoded) {
        check(!frame);
        frame = decoded;
      }
      position += prefix + n;
    }
    check(frame && frame.reset === keys.has(i), "关键帧表与实际 IDR 不一致");
    const { reset, ref, lsb, kind } = frame;
    let msb = prevMsb;
    if (reset) {
      check(lsb === 0);
      base = i;
      msb = 0;
    } else if (prevLsb - lsb >= modulus / 2) msb += modulus;
    else if (lsb - prevLsb > modulus / 2) msb -= modulus;
    if (ref) { prevLsb = lsb; prevMsb = msb; }
    check(lsb % 2 === 0 && msb + lsb >= 0 && Math.abs(base + (msb + lsb) / 2 - i) <= 16);
    display[i] = base + (msb + lsb) / 2;
    types[i] = kind;
  }
  return { display, types, period, keys, observe };
}

export function pictureOrder(codec, config, count) {
  const { length, prefix, step, parse } = codec === "avc1" ? avc(config) : hevc(config);
  check(length <= 16);
  const modulus = 2 ** length, seen = new Uint8Array(count);
  let base = 0, prevLsb = 0, prevMsb = 0, maxDisplay = -1;
  return (index, position, size, read, requireReset = false) => {
    const end = position + size;
    let frame;
    while (!frame && position + prefix < end) {
      const chunk = read(position, Math.min(prefix + 40, end - position));
      const n = chunk.readUIntBE(0, prefix);
      if (!n || position + prefix + n > end) {
        const error = new UnsupportedFrameOrder(`第 ${index + 1} 帧的 NAL 长度与 MP4 索引不符，无法安全重建`);
        error.zeroFirstNal = n === 0 && position === end - size;
        throw error;
      }
      frame = parse(chunk.subarray(prefix, prefix + n), n, () => read(position + prefix, n));
      position += prefix + n;
    }
    check(frame && (index > 0 || frame.reset));
    if (requireReset) check(frame.reset, "帧时长变化处没有独立的 IDR 起点，无法安全重建");
    const { lsb, reset, ref } = frame;
    let msb = prevMsb;
    if (reset) {
      check(lsb === 0 && maxDisplay === index - 1);
      base = index;
      msb = 0;
    } else if (prevLsb - lsb >= modulus / 2) msb += modulus;
    else if (lsb - prevLsb > modulus / 2) msb -= modulus;
    if (ref) { prevLsb = lsb; prevMsb = msb; }
    const display = base + (msb + lsb) / step;
    check(Number.isInteger(display) && display >= base && display < count && !seen[display] && Math.abs(display - index) <= 16,
      `第 ${index + 1} 帧的显示序号重复、越界或不连续，无法安全重建`);
    seen[display] = 1;
    maxDisplay = Math.max(maxDisplay, display);
    return display;
  };
}
