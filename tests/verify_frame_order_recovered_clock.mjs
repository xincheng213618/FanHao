import assert from "node:assert/strict";
import test from "node:test";
import { UnsupportedFrameOrder } from "../src/modules/fanhao/server/frame-order/picture-order.js";
import { recoverClock } from "../src/modules/fanhao/server/frame-order/recovered-clock.js";

const I = 2, P = 0, B = 1;

// Two synthetic IDR intervals. The four-picture groups decode as P B B B
// and present as B B B P. The container interpolates between references.
function reference({
  period = 1500, tail = "quarter", gap = 0, gap2 = 0, wide = false,
  adjust = [], secondAdjust = [], correction = 0,
} = {}) {
  const types = [I], display = [0], keys = new Set([0, 61]);
  function group() {
    const i = types.length;
    types.push(P, B, B, B);
    display.push(i + 3, i + 1, i, i + 2);
  }
  for (let k = 0; k < 15; k++) group();
  types.push(I);
  display.push(61);
  for (let k = 0; k < 15; k++) group();
  const endings = {
    quarter: [[P, B, B, B], [125, 123, 122, 124], 1, 1 / 4, 127],
    half: [[P], [123], 1 / 2, 1 / 2, 123],
    threeQuarters: [[P, B], [124, 122], 3 / 4, 3 / 4, 124],
    whole: [[P, B, B], [125, 122, 123], 1, 1, 125],
    double: [[I, P], [122, 124], 1 / 4, 2, 124],
    finalIDR: [[I], [122], 1 / 4, 2, 124],
  };
  const [pictures, ranks, transition, spacing, endFrames] = endings[tail];
  if (pictures[0] === I) keys.add(122);
  types.push(...pictures);
  display.push(...ranks);

  const n = types.length, scale = 90000, audioGaps = [];
  const lengths = Array(n).fill(Math.round(period));
  const set = (start, stop, frames) => lengths.fill(Math.round(period * frames), start, stop);
  set(0, 1, 2);
  set(1, 3, 1 / 2);
  set(3, 4, 5);
  set(56, 60, 1 / 4);
  set(60, 61, 4);
  set(117, 121, transition);
  set(121, n, spacing);
  function interrupt(i, frames, previous, wideJoin = false) {
    // A truncated group lacks either one or three B pictures. The IDR
    // resets its local display counter when audio resumes.
    if (wideJoin) {
      types.splice(i - 4, 4, P, B, B, P);
      display.splice(i - 4, 4, i - 2, i - 4, i - 3, i + 2);
      set(i - 9, i - 5, 3 / 4);
      set(i - 5, i - 2, 4 / 3);
      set(i - 2, i - 1, frames - 2);
    } else {
      types.splice(i - 4, 4, P, P, B, B);
      display.splice(i - 4, 4, i - 4, i, i - 3, i - 2);
      set(i - 9, i - 5, 1 / 4);
      set(i - 5, i - 4, 4);
      set(i - 4, i - 1, frames / 3);
    }
    audioGaps.push({ start: (i + previous) * period / scale, end: (i + previous + frames) * period / scale });
  }
  if (gap) interrupt(61, gap, 0, wide);
  if (gap2) interrupt(122, gap2, gap);
  adjust.forEach((value, i) => { lengths[56 + i] += value; });
  secondAdjust.forEach((value, i) => { lengths[117 + i] += value; });
  let total = 0;
  const ticks = Float64Array.from(lengths, duration => { total += duration; return total - duration; });
  // The movie edit duration is specified in milliseconds.
  const end = 90 * Math.round(((endFrames + gap + gap2) * period + correction) / 90);
  return {
    ticks, total, display: Int32Array.from(display), types: Uint8Array.from(types), keys, scale,
    delay: period * 2, period, end, audioGaps,
  };
}

function shortStart(n = 120, period = 48000, distance = 16) {
  const ticks = Float64Array.from({ length: n }, (_, i) => i < 3 ? i : (i - 2) * period);
  const display = Int32Array.from(ticks, (_, i) => i), types = new Uint8Array(n);
  types[0] = types[60] = I;
  types.fill(B, 21, 21 + distance);
  display[20] += distance;
  for (let i = 21; i <= 20 + distance; i++) display[i]--;
  const end = (n - 2) * period;
  return { ticks, total: end, display, types, keys: new Set([0, 60]), scale: 1200000, delay: 0, period, end };
}

// Rebuild the written DTS and PTS for every sample, including the edit delay.
// A plausible sum of durations alone could hide an error at an interior IDR.
function verify(input, expected, shift) {
  const original = structuredClone(input);
  const result = recoverClock(input);
  assert.deepEqual(input, original);
  assert.ok(result.offsets instanceof Int32Array);
  assert.ok(result.durations instanceof Uint32Array);
  assert.equal(result.offsets.length, expected.length);
  assert.equal(result.durations.length, expected.length);
  assert.equal(result.shift, shift);
  const ordered = [...expected].sort((a, b) => a - b);
  let dts = 0, moved = 0;
  for (let i = 0; i < expected.length; i++) {
    assert.equal(dts, ordered[i], "DTS at " + i);
    const ctts = result.offsets[i] + result.shift;
    assert.ok(ctts >= 0);
    assert.equal(dts + ctts - result.shift, expected[i], "PTS at " + i);
    assert.ok(result.durations[i] > 0);
    dts += result.durations[i];
    if (expected[i] !== ordered[i]) moved++;
  }
  assert.equal(moved, result.moved);
  assert.equal(dts, input.end);
  assert.equal(result.end, input.end);
  return result;
}

function reject(input, reason, change = () => {}) {
  change(input);
  assert.throws(() => recoverClock(input), UnsupportedFrameOrder, reason);
}

test("short start keeps both one-tick samples and all original decode times", () => {
  const input = shortStart();
  const result = verify(input, Array.from(input.display, rank => input.ticks[rank]), input.period);
  assert.deepEqual(result.info, { kind: "short-start", gaps: [], corrections: 0 });
  assert.deepEqual(Array.from(result.durations.slice(0, 4)), [1, 1, 47998, 48000]);
  assert.equal(result.moved, 17);
  reject(shortStart(119), "too few frames");
  reject(shortStart(120, 16), "period too small");
  reject(shortStart(120, 48000, 17), "display distance beyond 16");
  reject(shortStart(120, 48000, 0), "already in display order");
  reject(shortStart(120, 40000000), "duration does not fit unsigned 32 bits");
  reject(shortStart(), "nonzero edit delay", x => x.delay++);
  reject(shortStart(), "shifted lead", x => x.ticks[2]++);
  reject(shortStart(), "changed interior sample", x => x.ticks[87]--);
  reject(shortStart(), "inconsistent edit end", x => x.end++);
  reject(shortStart(), "reordered lead", x => x.display.set([0, 2, 1]));
  reject(shortStart(), "unexplained audio interruption", x => x.audioGaps = [{ start: 2, end: 3 }]);
  reject(shortStart(), "short-start IDR cannot move", x => x.display.set([60, 59], 59));
});

for (const tail of ["quarter", "half", "threeQuarters", "whole", "double"]) {
  test("reference clock reconstructs " + tail + " ending at each supported rate", () => {
    for (const period of [1500, 1501.5, 3000, 3003, 3600]) {
      const input = reference({ period, tail });
      const last = input.display.length - 1;
      const expected = Array.from(input.display, rank => Math.round(Math.min(last, rank) * period));
      const result = verify(input, expected, 2 * period);
      assert.deepEqual(result.info, {
        kind: "reference-clock", gaps: [], corrections: 0, corrected: 0, terminalSlot: tail !== "quarter",
      });
    }
  });
}

test("fractional corrections apply once at the validated IDR, without cumulative rounding drift", () => {
  for (const [period, adjust, correction] of [[3003, [22, 22, 22, 23], 90], [1501.5, [12, 12, 12, 12], 46.5]]) {
    const input = reference({ period, adjust, correction });
    const expected = Array.from(input.display, (rank, i) => Math.round(rank * period + (i < 61 ? 0 : correction)));
    const result = verify(input, expected, 2 * period);
    assert.equal(result.info.corrections, 1);
    assert.equal(result.info.corrected, correction);
  }
  reject(reference({ period: 3003, adjust: [23, 23, 23, 23], correction: 93 }), "correction over 90 ticks");
  reject(reference({ adjust: [3, 3, 3, 3], correction: 12 }), "correction at integer frame rate");
  reject(reference({ period: 3003 }), "correction away from IDR", x => {
    for (let i = 10; i < x.ticks.length; i++) x.ticks[i] += 3;
    x.total += 3;
  });
});

test("two validated IDR corrections accumulate without changing earlier sample times", () => {
  const input = reference({
    period: 3003, tail: "double", adjust: [3, 3, 3, 3], secondAdjust: [2, 2, 2, 2], correction: 22,
  });
  const expected = Array.from(input.display, (rank, i) =>
    Math.min(rank, 123) * 3003 + (i < 61 ? 0 : i < 122 ? 13 : 22));
  const result = verify(input, expected, 6006);
  assert.equal(result.info.corrections, 2);
  assert.equal(result.info.corrected, 22);
  reject(reference({
    period: 3003, tail: "finalIDR", adjust: [3, 3, 3, 3], correction: 13, gap2: 24,
  }), "cannot mix corrections and audio interruptions");
});

test("audio-confirmed interruptions preserve elapsed time and never invent a missing sample", () => {
  for (const [tail, gap, gap2, wide] of [["quarter", 299, 0, false], ["finalIDR", 18, 24, true]]) {
    const input = reference({ gap, gap2, tail, wide });
    const expected = Array.from(input.display, (rank, i) => (rank + (i >= 61 ? gap : 0) + (i >= 122 ? gap2 : 0)) * 1500);
    const result = verify(input, expected, 3000);
    const gaps = [{ index: 61, extra: gap, restart: (61 + gap) / 60 }];
    if (gap2) gaps.push({ index: 122, extra: gap + gap2, restart: (122 + gap + gap2) / 60 });
    assert.deepEqual(result.info.gaps, gaps);
    assert.equal(result.durations[59], wide ? 6000 : 3000);
    assert.equal(result.durations[60], (gap - (wide ? 2 : 0)) * 1500);
    assert.equal(result.info.terminalSlot, false);
  }
});

test("an unexplained, oversized or mismatched interruption is rejected", () => {
  const interrupted = () => reference({ gap: 18 });
  reject(reference({ gap: 300 }), "300-frame jump");
  reject(reference({ tail: "half", gap: 18 }), "jump combined with missing terminal slot");
  reject(reference({ tail: "finalIDR" }), "final IDR without a jump");
  reject(interrupted(), "no audio evidence", x => x.audioGaps.pop());
  reject(interrupted(), "unmatched audio break", x => x.audioGaps.push({ start: 2, end: 3 }));
  reject(interrupted(), "audio resumes too late", x => x.audioGaps[0].end += 1.1 / 60);
  reject(interrupted(), "audio begins too early", x => x.audioGaps[0].start -= 8.1 / 60);
  reject(interrupted(), "B picture beyond the last reference near an audio interruption", x => x.display[60] = 62);
  reject(reference({ tail: "finalIDR", gap: 18 }), "gap is not at an IDR", x => x.keys.delete(61));
  reject(reference({ tail: "finalIDR", gap: 18, gap2: 24 }), "wrong order", x => x.audioGaps.reverse());
});

test("edit duration tolerance is inclusive and cannot mask an incorrect timebase", () => {
  for (const sign of [-1, 1]) {
    const input = reference();
    input.end = 127 * input.period + sign * 45;
    verify(input, Array.from(input.display, rank => rank * 1500), 3000);
    input.end += sign;
    assert.throws(() => recoverClock(input), /编辑表时长/);
  }
  reject(reference({ period: 2000 }), "unsupported delay and rate");
  reject(reference({ period: 1500.25 }), "unsupported fraction");
  reject(reference(), "wrong scale", x => x.scale = 48000);
  reject(reference(), "delay mismatch", x => x.delay++);
  reject(reference(), "fractional edit time", x => x.end += 0.5);
});

test("every interior timestamp is checked even when adjacent errors cancel in the total", () => {
  const input = reference();
  for (let i = 1; i < input.ticks.length; i++) {
    const changed = structuredClone(input);
    // Transfer one twelfth of a frame from sample i to i-1. Durations
    // remain positive multiples of the supported unit throughout.
    changed.ticks[i] += input.period / 12;
    reject(changed, "shifted timestamp at index " + i);
  }
});

test("plausible total duration cannot override malformed timing, ranks or frame types", () => {
  const invalid = {
    "missing key at zero": x => x.keys.delete(0),
    "only one key": x => x.keys.delete(61),
    "key outside sample table": x => x.keys.add(x.ticks.length),
    "nonintegral key index": x => x.keys.add(61.5),
    "key points at a P picture": x => x.types[61] = P,
    "short display table": x => x.display = x.display.slice(1),
    "short type table": x => x.types = x.types.slice(1),
    "wrong opening rank sequence": x => x.display.set([0, 4, 1, 2, 3]),
    "wrong opening frame type": x => x.types[1] = B,
    "unknown picture type": x => x.types[8] = 9,
    "too many consecutive B pictures": x => x.types[9] = B,
    "duplicate presentation slot": x => x.display[7] = 6,
    "B pictures cross references but still form a permutation": x => {
      [x.display[8], x.display[10]] = [x.display[10], x.display[8]];
    },
    "rank crosses the IDR": x => x.display[60] = 61,
    "rank before IDR base": x => x.display[63] = 60,
    "excessive reorder distance": x => x.display[7] = 11,
    "zero duration": x => x.ticks[10] = x.ticks[9],
    "excessive final duration": x => x.total += 300 * x.period,
  };
  for (const [reason, change] of Object.entries(invalid)) reject(reference(), reason, change);
});
