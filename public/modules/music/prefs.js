// 播放偏好持久化（localStorage 读写），原先位于 music-page.js 尾部。
import { normalizePlaybackSpeed } from "./format.js";

const MUSIC_LAST_TRACK_KEY = "fanhao.music.lastTrack";
const MUSIC_QUEUE_KEY = "fanhao.music.queue.v1:";
const MUSIC_PLAYBACK_SPEED_KEY = "fanhao.music.playbackSpeed";
const PLAYLIST_CREATION_RECEIPTS_KEY = "fanhao.music.playlist-creation-receipts.v1";
const M3U_SOURCE_FINGERPRINT = /^\d{1,10}:[a-f0-9]{16}$/u;

export function fingerprintM3uSource(source) {
  // An HTTP-compatible lookup hint. The server verifies the complete import intent on replay.
  let first = 2166136261;
  let second = 0;
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = (Math.imul(second, 31) + code) | 0;
  }
  const hex = value => (value >>> 0).toString(16).padStart(8, "0");
  return `${source.length}:${hex(first)}${hex(second)}`;
}

function storedPlaylistCreations() {
  try {
    const records = JSON.parse(window.sessionStorage?.getItem(PLAYLIST_CREATION_RECEIPTS_KEY) || "[]");
    return Array.isArray(records) ? records.filter(record => typeof record?.owner === "string" && record.owner
      && typeof record.revision === "string" && typeof record.key === "string" && /^[a-zA-Z0-9_-]{1,80}$/u.test(record.key)) : [];
  } catch { return []; }
}

export function readPendingPlaylistCreations(account) {
  return storedPlaylistCreations().filter(record => record.owner === account.owner && record.revision === account.revision);
}

export function updatePendingPlaylistCreation(account, key, pending, m3uFingerprint) {
  if (!account.owner) return;
  try {
    const records = storedPlaylistCreations().filter(record => record.owner !== account.owner || record.revision !== account.revision || record.key !== key);
    if (pending) records.push({ key, owner: account.owner, revision: account.revision,
      ...(M3U_SOURCE_FINGERPRINT.test(m3uFingerprint) ? { m3uFingerprint } : {}) });
    if (records.length) window.sessionStorage?.setItem(PLAYLIST_CREATION_RECEIPTS_KEY, JSON.stringify(records));
    else window.sessionStorage?.removeItem(PLAYLIST_CREATION_RECEIPTS_KEY);
  } catch { /* The current creation can still continue without tab storage. */ }
}

// Keep the original bytes as well as the normalized record. A delayed detail
// response must not undo another tab's edit, even when the current ID is unchanged.
export function capturePlaybackPreference(owner) {
  const key = owner ? MUSIC_QUEUE_KEY + owner : MUSIC_LAST_TRACK_KEY;
  try {
    const raw = window.localStorage?.getItem(key);
    const parsed = JSON.parse(raw || "null");
    const saved = owner ? queuePreference(parsed) : parsed;
    if (!saved || typeof saved !== "object") return null;
    return {
      saved,
      isCurrent() {
        try { return window.localStorage?.getItem(key) === raw; }
        catch { return false; }
      }
    };
  } catch {
    return null;
  }
}

export function readMusicQueuePreference(owner) {
  return owner ? capturePlaybackPreference(owner)?.saved ?? null : null;
}

function queuePreference(saved) {
  if (!Array.isArray(saved?.tracks) || typeof saved.currentId !== "string") return null;
  const seen = new Set();
  const tracks = [];
  for (const item of saved.tracks) {
    if (typeof item?.id !== "string" || !item.id || seen.has(item.id)) continue;
    const track = queueTrackSnapshot(item);
    try {
      const id = encodeURIComponent(track.id);
      track.coverUrl = track.hasCover ? `/media/music-cover/${id}` : "";
      track.downloadUrl = track.hasDownload ? `/media/music-download/${id}` : "";
    } catch { continue; }
    seen.add(item.id);
    tracks.push(track);
  }
  return { tracks, currentId: seen.has(saved.currentId) ? saved.currentId : "",
    playlistId: typeof saved.playlistId === "string" ? saved.playlistId : "" };
}

export function writeMusicQueuePreference(owner, tracks, currentId, playlistId) {
  if (!owner) return false;
  try {
    const record = { tracks: tracks.map(queueTrackSnapshot), currentId };
    if (playlistId) record.playlistId = playlistId;
    window.localStorage.setItem(MUSIC_QUEUE_KEY + owner, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

function queueTrackSnapshot(track) {
  return {
    id: track.id,
    title: typeof track.title === "string" ? track.title : "",
    artist: typeof track.artist === "string" ? track.artist : "",
    album: typeof track.album === "string" ? track.album : "",
    durationMs: Number.isFinite(track.durationMs) ? Math.max(0, track.durationMs) : 0,
    favorite: Boolean(track.favorite),
    rating: Number.isInteger(track.rating) ? Math.max(0, Math.min(5, track.rating)) : 0,
    hasCover: Boolean(track.coverUrl || track.hasCover),
    hasDownload: Boolean(track.downloadUrl || track.hasDownload)
  };
}

export function writeLastTrackPreference(record) {
  try {
    window.localStorage?.setItem(MUSIC_LAST_TRACK_KEY, JSON.stringify(record || {}));
  } catch {}
}

export function readVolumePreference() {
  try {
    const value = Number(window.localStorage?.getItem("fanhao.music.volume") || 0.82);
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.82;
  } catch {
    return 0.82;
  }
}

export function writeVolumePreference(value) {
  try {
    window.localStorage?.setItem("fanhao.music.volume", String(value));
  } catch {}
}

export function readPlaybackSpeedPreference() {
  try {
    return normalizePlaybackSpeed(window.localStorage?.getItem(MUSIC_PLAYBACK_SPEED_KEY));
  } catch {
    return 1;
  }
}

export function writePlaybackSpeedPreference(value) {
  try {
    window.localStorage?.setItem(MUSIC_PLAYBACK_SPEED_KEY, String(normalizePlaybackSpeed(value)));
  } catch {}
}

export function readRepeatPreference() {
  try {
    return window.localStorage?.getItem("fanhao.music.repeat") || "all";
  } catch {
    return "all";
  }
}

export function writeRepeatPreference(value) {
  try {
    window.localStorage?.setItem("fanhao.music.repeat", value);
  } catch {}
}

export function readShufflePreference() {
  try {
    return window.localStorage?.getItem("fanhao.music.shuffle") === "1";
  } catch {
    return false;
  }
}

export function writeShufflePreference(value) {
  try {
    window.localStorage?.setItem("fanhao.music.shuffle", value ? "1" : "0");
  } catch {}
}
