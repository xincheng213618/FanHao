import { UnsupportedFrameOrder } from "./picture-order.js";

function requireClock(ok, reason = "码流顺序和容器节奏未能相互验证") {
  if (!ok) throw new UnsupportedFrameOrder(reason);
}

// A display rank belongs to one IDR interval. Reordered pictures may not leak
// into the next interval. A missing B-picture slot at an interrupted join is
// treated as elapsed time, never filled with a guessed or duplicated sample.
function finish(times, end, initialDelay, info) {
  const count = times.length;
  const sorted = times.slice().sort();
  const offsets = new Int32Array(count), durations = new Uint32Array(count);
  let shift = initialDelay, moved = 0;
  requireClock(sorted[0] === 0 && Number.isSafeInteger(end) && end < 0x100000000);
  for (let i = 0; i < count; i++) {
    const delta = (i + 1 === count ? end : sorted[i + 1]) - sorted[i];
    const offset = times[i] - sorted[i];
    requireClock(Number.isSafeInteger(delta) && delta > 0 && Math.abs(offset) < 0x40000000);
    durations[i] = delta;
    offsets[i] = offset;
    shift = Math.max(shift, -offset);
    if (offset) moved++;
  }
  requireClock(moved > 0 && shift > 0 && shift < 0x40000000);
  return { offsets, durations, moved, shift, end, info };
}

// Only the narrow AVC layout in which both early sub-tick samples stay in
// place. All original timestamp positions AND per-picture durations survive.
function shortStart({ ticks, end, display, delay, period, total }) {
  const n = ticks.length;
  requireClock(delay === 0 && Number.isInteger(period) && period > 16 &&
    ticks[1] === 1 && ticks[2] === 2 && ticks[3] === period && end === total && total === (n - 2) * period);
  const times = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    requireClock(i < 3 ? display[i] === i : ticks[i] === (i - 2) * period && display[i] >= 3);
    requireClock(display[i] < n && Math.abs(i - display[i]) <= 16);
    times[i] = ticks[display[i]];
  }
  return finish(times, end, 0, { kind:"short-start", gaps:[], corrections:0 });
}

// A specific broken remux layout. Original I/P timestamps were used as
// interpolation nodes for the stts table, one sample before each reference
// picture. Verify EVERY interval against the bitstream. This is not a VFR
// fallback and a nominal rate or a plausible total duration alone never suffices.
export function recoverClock(input) {
  const { ticks, total, display, types, keys, delay, period, end, scale, audioGaps = [] } = input;
  const n = ticks.length, last = n - 1;
  requireClock(n >= 120 && display.length === n && types.length === n &&
    keys.has(0) && keys.size >= 2 && period > 0 && Number.isSafeInteger(period * 2));
  for (const i of keys) requireClock(Number.isInteger(i) && i >= 0 && i < n && types[i] === 2 && display[i] === i);
  if (ticks[1] === 1) {
    requireClock(!audioGaps.length);
    return shortStart(input);
  }
  requireClock(scale === 90000 && [3000,3003,6000,6006,7200].includes(delay) && delay === 2 * period);
  requireClock([0,4,2,1,3].every((p,i) => display[i] === p) &&
    types[0] === 2 && types[1] === 0 && types[2] === 1 && types[3] === 1 && types[4] === 1);
  const units = new Int32Array(n), residual = new Float64Array(n);
  const anchor = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const duration = (i === last ? total : ticks[i+1]) - ticks[i];
    const q = Math.round(duration * 12 / period);
    requireClock(q > 0 && q <= 12 * 300 && duration > 0);
    const error = duration - q * period / 12;
    requireClock(error >= -1 && error <= 90);
    units[i] = q;
    residual[i] = error;
    anchor[i] = sum / 12;
    sum += q;
    requireClock(Number.isInteger(display[i]) && Math.abs(display[i] - i) <= 3 &&
      (types[i] === 0 || types[i] === 1 || types[i] === 2));
  }
  requireClock([24,6,6,60].every((q,i) => units[i] === q && residual[i] <= 1));
  const correction = new Float64Array(n), gaps = [];
  let previous = 1, earlier = 0, extra = 0, corrected = 0, corrections = 0;
  for (let i = 5; i < n; i++) {
    if (types[i] === 1) {
      requireClock(display[i] > display[earlier] && display[i] < display[previous]);
      continue;
    }
    requireClock(i - previous <= 4 && Number.isInteger(anchor[i-1]));
    if (previous > 1) {
      let adjust = 0;
      for (let j = previous - 1; j < i - 1; j++) {
        requireClock(units[j] === units[previous-1]);
        if (residual[j] > 1) adjust += residual[j];
      }
      // Preserve sub-millisecond clock corrections only where a single
      // presentation interval was spread over a whole group before an IDR.
      if (adjust) {
        requireClock(keys.has(i) && display[previous] === i - 1 && display[i] === i &&
          adjust <= 90 && [3003,6006].includes(delay));
        corrected += adjust;
        corrections++;
      }
    }
    const delta = anchor[i-1] - display[i] - extra;
    if (delta) {
      const restart = anchor[i-1] * period / scale;
      requireClock(delta > 0 && delta < 300 && keys.has(i) && display[i] === i &&
        !corrected && display[previous] >= i && display[previous] < i + 3);
      const gap = audioGaps[gaps.length];
      requireClock(gap && Math.abs(gap.end - restart) < period / scale &&
        Math.abs(gap.start - (i + extra) * period / scale) < 8 * period / scale,
        "视频跳点和音轨中断不一致");
      extra += delta;
      gaps.push({ index:i, extra, restart });
    }
    requireClock(display[i] + extra === anchor[i-1] && display[i] > display[previous] - delta);
    correction[i] = corrected;
    earlier = previous;
    previous = i;
  }
  const tail = units[previous - 1];
  for (let i = previous - 1; i < n; i++) requireClock(units[i] === tail && residual[i] <= 1);
  const beyond = display[previous] === n;
  if (beyond) {
    requireClock(!gaps.length && ((previous === last && (tail === 6 || tail === 24)) ||
      (previous === last-1 && tail === 9) || (previous === last-2 && tail === 12)));
  } else {
    requireClock(display[previous] === last && ((previous === last - 3 && tail === 3) ||
      (gaps.length && previous === last && keys.has(last) && tail === 24)));
  }
  requireClock(gaps.length === audioGaps.length && (!gaps.length || !corrections));
  const expectedEnd = period * (n + extra + Number(!beyond)) + corrected;
  requireClock(Math.abs(expectedEnd - end) <= 45, "节奏推算与编辑表时长不符");
  const times = new Float64Array(n);
  let offset = 0, adj = 0, gapIndex = 0, base = 0, maximum = -1;
  for (let i = 0; i < n; i++) {
    if (keys.has(i)) {
      const gap = gaps[gapIndex];
      if (gap?.index === i) {
        offset = gap.extra;
        gapIndex++;
      } else requireClock(maximum === i - 1);
      adj = correction[i];
      base = i;
    }
    let slot = display[i];
    requireClock(slot >= base);
    if (beyond && i === previous) slot = last;
    maximum = Math.max(maximum, slot);
    times[i] = Math.round((slot + offset) * period + adj);
    requireClock(times[i] < end);
  }
  return finish(times, end, delay, { kind:"reference-clock", gaps, corrections, corrected, terminalSlot:beyond });
}

