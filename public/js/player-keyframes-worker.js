// Read timing tables from the actual direct-play URL, including any playback
// copy selected by the server. Never scan the media payload for keyframes.
const MiB = 1024 * 1024;

function check(condition) {
  if (!condition) throw new Error("Unsupported MP4 seek index");
}

async function openIndex(url) {
  let size, etag, requests = 0, budget = 12 * MiB;
  const windows = [];
  async function read(start, length) {
    check(start >= 0 && length > 0 && (!size || start + length <= size));
    const cached = windows.find(w => start >= w.start && start + length <= w.end);
    if (cached) return new DataView(cached.bytes.buffer, start - cached.start, length);
    const count = Math.min(Math.max(length, 32768), size ? size - start : Infinity);
    check(count <= budget);
    budget -= count;
    let bytes;
    for (let offset = 0; offset < count;) {
      check(++requests <= 24);
      const from = start + offset, end = start + Math.min(count, offset + 4 * MiB) - 1;
      const res = await fetch(url, {
        headers: { Range: "bytes=" + from + "-" + end }, cache: "no-store", mode: "same-origin",
        redirect: "error", priority: "low"
      });
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get("Content-Range"));
      const tag = res.headers.get("ETag");
      if (res.status !== 206 || !range || !tag || (etag && tag !== etag)
          || Number(range[1]) !== from || !Number.isSafeInteger(Number(range[3]))
          || (size && size !== Number(range[3])) || Number(range[2]) !== Math.min(end, Number(range[3]) - 1)
          || Number(res.headers.get("Content-Length")) !== Number(range[2]) - from + 1) {
        await res.body?.cancel();
        throw new Error("Invalid MP4 range");
      }
      size = Number(range[3]);
      etag = tag;
      check(start + length <= size);
      bytes ??= new Uint8Array(Math.min(count, size - start));
      const part = new Uint8Array(await res.arrayBuffer());
      check(part.length === Number(range[2]) - from + 1);
      bytes.set(part, offset);
      offset += part.length;
      if (offset === bytes.length) break;
    }
    windows.push({ start, end: start + bytes.length, bytes });
    return new DataView(bytes.buffer, 0, length);
  }

  await read(0, 8);
  let boxes = 0;
  async function children(parent) {
    const list = [];
    for (let p = parent.start; p < parent.end;) {
      check(++boxes <= 512 && parent.end - p >= 8);
      const header = await read(p, Math.min(16, parent.end - p));
      const small = header.getUint32(0);
      const length = small === 1 ? Number(header.getBigUint64(8)) : small || parent.end - p;
      const start = p + (small === 1 ? 16 : 8);
      const end = p + length;
      check(end >= start && end <= parent.end);
      const type = String.fromCharCode(...new Uint8Array(header.buffer, header.byteOffset + 4, 4));
      list.push({ type, start, end });
      p = end;
    }
    return list;
  }
  const data = (box, limit = Infinity) => read(box.start, Math.min(box.end - box.start, limit));
  return { root: { start: 0, end: size }, children, data };
}

function one(boxes, type) {
  const matches = boxes.filter(box => box.type === type);
  check(matches.length === 1);
  return matches[0];
}

function timescale(header) {
  const version = header.getUint8(0);
  check(version <= 1);
  const scale = header.getUint32(version ? 20 : 12);
  check(scale > 0);
  return scale;
}

// A simple trim, optionally preceded by an empty edit, maps track time to
// the video element's timeline. More complex edit lists keep exact seeking.
function editOffset(table, movieScale, trackScale) {
  const version = table.getUint8(0), count = table.getUint32(4);
  check(version <= 1 && (count === 1 || count === 2));
  let delay = 0;
  for (let i = 0; i < count; i++) {
    const p = 8 + i * (version ? 20 : 12);
    const time = version ? Number(table.getBigInt64(p + 8)) : table.getInt32(p + 4);
    check(table.getUint32(p + (version ? 16 : 8)) === 65536);
    if (i === count - 1) {
      check(time >= 0 && Number.isSafeInteger(time));
      return delay - time / trackScale;
    }
    check(time === -1);
    delay = (version ? Number(table.getBigUint64(p)) : table.getUint32(p)) / movieScale;
  }
}

// Walk compressed timing runs once, retaining times only for sync samples.
function applyTiming(sync, ticks, table, composition) {
  const version = table.getUint8(0), rows = table.getUint32(4);
  check(version <= (composition ? 1 : 0) && 8 + rows * 8 === table.byteLength);
  let samples = 0, time = 0, key = 0;
  for (let row = 0; row < rows; row++) {
    const p = 8 + row * 8, count = table.getUint32(p);
    const value = version ? table.getInt32(p + 4) : table.getUint32(p + 4);
    check(count > 0 && samples + count <= 0xffffffff);
    while (key < ticks.length) {
      const sample = sync.getUint32(8 + key * 4) - 1;
      if (sample >= samples + count) break;
      check(sample >= samples);
      ticks[key++] += composition ? value : time + (sample - samples) * value;
    }
    if (!composition) time += count * value;
    samples += count;
  }
  check(key === ticks.length && Number.isSafeInteger(time));
  return samples;
}

async function keyframes(url, duration) {
  const { root, children, data } = await openIndex(url);
  const movie = await children(one(await children(root), "moov"));
  check(!movie.some(box => box.type === "mvex"));
  let video;
  for (const track of movie.filter(box => box.type === "trak")) {
    const boxes = await children(track);
    const media = await children(one(boxes, "mdia"));
    const handler = await data(one(media, "hdlr"), 12);
    if (handler.getUint32(8) !== 0x76696465) continue; // vide
    check(!video);
    video = { boxes, media };
  }
  check(video);
  const scale = timescale(await data(one(video.media, "mdhd"), 24));
  const edit = video.boxes.find(box => box.type === "edts");
  const shift = edit ? editOffset(await data(one(await children(edit), "elst"), 48),
    timescale(await data(one(movie, "mvhd"), 24)), scale) : 0;
  const tables = await children(one(await children(one(video.media, "minf")), "stbl"));
  const sync = await data(one(tables, "stss"));
  const count = sync.getUint32(4);
  check(count >= 2 && count <= 250000 && 8 + count * 4 === sync.byteLength);
  const times = new Float64Array(count);
  const samples = applyTiming(sync, times, await data(one(tables, "stts")), false);
  if (tables.some(box => box.type === "ctts")) {
    check(applyTiming(sync, times, await data(one(tables, "ctts")), true) === samples);
  }
  let n = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i] / scale + shift;
    if (t < -0.000001 || t >= duration) continue;
    check(!n || t > times[n - 1]);
    times[n++] = Math.max(0, t);
  }
  check(n >= 2);
  return times.subarray(0, n);
}

self.onmessage = async ({ data }) => {
  try {
    const times = await keyframes(data.url, data.duration);
    self.postMessage(times, [times.buffer]);
  } catch {
    // Indexing is optional. An unusable file or response must not stall play.
    self.postMessage(null);
  }
};
