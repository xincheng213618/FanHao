const STORAGE_KEY = "fanhao.shortVideo.galleryCheckpoints.v1";
const MAX_CHECKPOINTS = 32;

function checkpointKey(videoId, account) {
  const id = String(videoId ?? "").trim();
  if (!id || typeof account?.owner !== "string" || typeof account.revision !== "string") return null;
  return JSON.stringify([account.owner, account.revision, id]);
}

function fingerprint(value) {
  let first = 2166136261;
  let second = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = (Math.imul(second, 31) + code) | 0;
  }
  return `${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
}

function describeAlbum(entries, index) {
  if (!Array.isArray(entries) || !Number.isInteger(index) || index < 0 || index >= entries.length) return null;
  if (typeof entries[index]?.url !== "string" || !entries[index].url) return null;
  // Compare the ordered album and selected media without storing their URLs.
  const identities = entries.map((entry) => [entry?.type, entry?.url, entry?.posterUrl]);
  return {
    album: fingerprint(JSON.stringify(identities)),
    item: fingerprint(JSON.stringify(identities[index]))
  };
}

function isCheckpoint(value) {
  return Number.isInteger(value?.index) && value.index >= 0
    && typeof value.paused === "boolean"
    && typeof value.album === "string" && typeof value.item === "string";
}

function pausedMotionPosition(entries, { index, paused, motionTime }) {
  return paused && entries[index]?.type === "video" && Number.isFinite(motionTime) && motionTime > 0
    ? { motionTime }
    : {};
}

export function createShortVideoGalleryCheckpointStore({ getStorage = () => globalThis.sessionStorage } = {}) {
  const checkpoints = new Map();
  let storageValue;

  function refresh() {
    try {
      const storage = getStorage();
      if (!storage) return;
      const value = storage.getItem(STORAGE_KEY);
      if (value === storageValue) return;
      checkpoints.clear();
      storageValue = value;
      const saved = JSON.parse(value || "[]");
      if (!Array.isArray(saved)) return;
      for (const row of saved.slice(-MAX_CHECKPOINTS)) {
        if (Array.isArray(row) && typeof row[0] === "string" && isCheckpoint(row[1])) {
          checkpoints.set(row[0], row[1]);
        }
      }
    } catch {
      // The tab can still keep a checkpoint in memory when storage is unavailable.
    }
  }

  function read(videoId, entries, account) {
    const key = checkpointKey(videoId, account);
    if (key === null) return null;
    refresh();
    const saved = checkpoints.get(key);
    if (!saved) return null;
    const identity = describeAlbum(entries, saved.index);
    if (!identity || identity.album !== saved.album || identity.item !== saved.item) return null;
    return { index: saved.index, paused: saved.paused, ...pausedMotionPosition(entries, saved) };
  }

  function save(videoId, entries, account, checkpoint) {
    const key = checkpointKey(videoId, account);
    if (key === null || typeof checkpoint?.paused !== "boolean") return false;
    const identity = describeAlbum(entries, checkpoint.index);
    if (!identity) return false;
    refresh();
    checkpoints.delete(key);
    checkpoints.set(key, {
      ...identity, index: checkpoint.index, paused: checkpoint.paused, ...pausedMotionPosition(entries, checkpoint)
    });
    if (checkpoints.size > MAX_CHECKPOINTS) checkpoints.delete(checkpoints.keys().next().value);
    try {
      const storage = getStorage();
      if (storage) {
        const value = JSON.stringify([...checkpoints]);
        storage.setItem(STORAGE_KEY, value);
        storageValue = value;
      }
    } catch {
      // The in-memory checkpoint remains valid for this loaded tab.
    }
    return true;
  }

  return { read, save };
}
