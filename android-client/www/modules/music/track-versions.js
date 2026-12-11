const VERSION_KINDS = [
  { kind: "acoustic", label: "不插电", pattern: /\b(?:acoustic|unplugged)\b|不插电/iu },
  { kind: "live", label: "现场版", pattern: /\b(?:live|concert)\b|现场|演唱会/iu },
  { kind: "remix", label: "Remix", pattern: /\b(?:remix|mix)\b|混音/iu },
  { kind: "dj", label: "DJ 版", pattern: /\bdj\b|电音版/iu },
  { kind: "instrumental", label: "伴奏", pattern: /\b(?:instrumental|karaoke)\b|伴奏|纯音乐/iu },
  { kind: "demo", label: "Demo", pattern: /\bdemo\b|小样/iu },
  { kind: "cover", label: "翻唱版", pattern: /\bcover\b|翻唱/iu },
  { kind: "remaster", label: "重制版", pattern: /\bremaster(?:ed)?\b|重制/iu },
  { kind: "edit", label: "剪辑版", pattern: /\b(?:radio\s+edit|edit|short\s+version)\b|剪辑版|电台版/iu },
  { kind: "piano", label: "钢琴版", pattern: /\bpiano\b|钢琴版/iu },
  { kind: "extended", label: "加长版", pattern: /\bextended\b|加长版/iu }
];

const VERSION_KIND_ORDER = new Map([
  ["original", 0],
  ["acoustic", 1],
  ["live", 2],
  ["remix", 3],
  ["dj", 4],
  ["instrumental", 5],
  ["piano", 6],
  ["demo", 7],
  ["cover", 8],
  ["remaster", 9],
  ["edit", 10],
  ["extended", 11]
]);

const versionFactsByTrack = new WeakMap();

export function getTrackVersionInfo(track = {}) {
  const { title, baseTitle, descriptor, kind, label, groupKey } = trackVersionFacts(track);
  return { baseTitle, descriptor, kind, label, key: groupKey || `id:${track.id || title}` };
}

function trackVersionFacts(track) {
  const sourceTitle = String(track.title || track.fileName || "");
  const sourceArtist = String(track.artist || "");
  const cached = versionFactsByTrack.get(track);
  if (cached?.sourceTitle === sourceTitle && cached.sourceArtist === sourceArtist) return cached;

  const title = sourceTitle.normalize("NFKC").trim();
  const artist = sourceArtist.normalize("NFKC").trim();
  const peeled = peelTrackVersion(title);
  const kind = peeled.version?.kind || "original";
  const label = peeled.version?.label || "原版";
  const baseTitle = peeled.baseTitle || title;
  const normalizedArtist = normalizeVersionText(artist);
  const safeArtist = normalizedArtist && !["未知歌手", "待识别"].includes(artist) ? normalizedArtist : "";
  const normalizedTitle = normalizeVersionText(baseTitle);
  const facts = {
    sourceTitle,
    sourceArtist,
    title,
    baseTitle,
    descriptor: peeled.descriptor,
    kind,
    label,
    groupKey: normalizedTitle && safeArtist ? `${normalizedTitle}|${safeArtist}` : ""
  };
  // Keep parsing results with the DTO, without sharing the caller's result object.
  if (typeof track === "object" || typeof track === "function") versionFactsByTrack.set(track, facts);
  return facts;
}

export function buildTrackVersionGroups(tracks = []) {
  const groups = new Map();
  for (const [index, track] of (Array.isArray(tracks) ? tracks : []).entries()) {
    if (!track?.id) continue;
    const info = getTrackVersionInfo(track);
    const entry = { track, info, index };
    const versions = groups.get(info.key);
    if (versions) versions.push(entry);
    else groups.set(info.key, [entry]);
  }
  return Array.from(groups.values(), versions => materializeTrackVersionGroup(versions[0], versions));
}

function materializeTrackVersionGroup(first, versions) {
  versions.sort((left, right) => {
    const kindOrder = (VERSION_KIND_ORDER.get(left.info.kind) ?? 99) - (VERSION_KIND_ORDER.get(right.info.kind) ?? 99);
    return kindOrder || left.index - right.index;
  });
  const tracks = versions.map(item => item.track);
  return {
    key: first.info.key, baseTitle: first.info.baseTitle, artist: first.track.artist || "",
    versions, tracks, primary: tracks[0] || null
  };
}

// Accepted catalogue snapshots have stable slots and grouping metadata. A new
// snapshot replaces any changed slots. Callers may retain earlier groups.
export function createTrackVersionGrouping() {
  const entries = [];
  const buckets = new Map();
  let source = null;
  let groups = [];

  return function groupCatalogueTracks(tracks, previousTracks = null) {
    if (!Array.isArray(tracks)) return [];
    if (source === tracks) return groups;
    if (source !== previousTracks) {
      entries.length = 0;
      buckets.clear();
    }
    const changed = new Set();
    const length = Math.max(entries.length, tracks.length);
    for (let index = 0; index < length; index++) {
      const previous = entries[index];
      const track = tracks[index];
      if (previous?.track === track) continue;
      if (previous) {
        const bucket = buckets.get(previous.info.key);
        bucket.members.delete(previous);
        changed.add(bucket);
      }
      entries[index] = null;
      if (!track?.id) continue;
      const info = getTrackVersionInfo(track);
      const entry = { track, info, index };
      let bucket = buckets.get(info.key);
      if (!bucket) {
        bucket = { key: info.key, members: new Set(), firstIndex: index, group: null };
        buckets.set(info.key, bucket);
      }
      bucket.members.add(entry);
      entries[index] = entry;
      changed.add(bucket);
    }
    entries.length = tracks.length;

    for (const bucket of changed) {
      if (!bucket.members.size) {
        buckets.delete(bucket.key);
        continue;
      }
      const versions = Array.from(bucket.members.values());
      const first = versions.reduce((left, right) => left.index < right.index ? left : right);
      bucket.firstIndex = first.index;
      bucket.group = materializeTrackVersionGroup(first, versions);
    }
    const byFirstIndex = [];
    for (const bucket of buckets.values()) byFirstIndex[bucket.firstIndex] = bucket.group;
    groups = byFirstIndex.filter(Boolean);
    source = tracks;
    return groups;
  };
}

export function findTrackVersionGroup(groups = [], trackId = "") {
  const id = String(trackId || "").trim();
  if (!id) return null;
  return (Array.isArray(groups) ? groups : []).find((group) => group.tracks?.some((track) => track.id === id)) || null;
}

function peelTrackVersion(title) {
  let baseTitle = String(title || "").trim();
  const descriptors = [];
  for (let attempt = 0; attempt < 3 && baseTitle; attempt += 1) {
    const bracketed = baseTitle.match(/^(.*?)\s*[\(\[（【]\s*([^()\[\]（）【】]{1,48})\s*[\)\]）】]\s*$/u);
    if (bracketed) {
      const version = versionKind(bracketed[2]);
      if (version && bracketed[1].trim()) {
        descriptors.push({ ...version, descriptor: bracketed[2].trim() });
        baseTitle = bracketed[1].trim();
        continue;
      }
    }
    const suffixed = baseTitle.match(/^(.*?)\s*[-–—·]\s*([^()\[\]（）【】]{1,48})\s*$/u);
    if (suffixed) {
      const version = versionKind(suffixed[2]);
      if (version && suffixed[1].trim()) {
        descriptors.push({ ...version, descriptor: suffixed[2].trim() });
        baseTitle = suffixed[1].trim();
        continue;
      }
    }
    break;
  }
  const version = descriptors[0] || null;
  return {
    baseTitle,
    descriptor: descriptors.map((item) => item.descriptor).join(" · "),
    version
  };
}

function versionKind(value) {
  const descriptor = String(value || "").normalize("NFKC").trim();
  if (!descriptor) return null;
  return VERSION_KINDS.find((item) => item.pattern.test(descriptor)) || null;
}

function normalizeVersionText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\s·•_]+/gu, "")
    .trim();
}
