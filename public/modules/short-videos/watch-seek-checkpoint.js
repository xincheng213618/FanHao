const STORAGE_KEY = "fanhao.shortVideo.pendingWatchSeeks.v1";
const MAX_CHECKPOINTS = 32;
const CHECKPOINT_AGE_MS = 5 * 60_000;

export function createShortVideoWatchSeekCheckpoint({
  getAccount, getStorage = () => globalThis.sessionStorage, now = Date.now
}) {
  const checkpoints = new Map();
  let storageValue;

  function keyFor(videoId) {
    let account;
    try { account = getAccount(); } catch { return null; }
    return account?.owner && videoId ? JSON.stringify([account.owner, account.revision, videoId]) : null;
  }

  function refresh() {
    try {
      const storage = getStorage();
      if (!storage) return;
      const value = storage.getItem(STORAGE_KEY);
      if (value === storageValue) return;
      checkpoints.clear();
      storageValue = value;
      const rows = JSON.parse(value || "[]");
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-MAX_CHECKPOINTS)) {
        const checkpoint = row?.[1];
        if (typeof row?.[0] === "string" && Number.isSafeInteger(checkpoint?.progressMs)
          && checkpoint.progressMs >= 0 && Number.isFinite(checkpoint.savedAt)
          && (checkpoint.id == null || typeof checkpoint.id === "string")) {
          checkpoints.set(row[0], checkpoint);
        }
      }
    } catch {
      // Session storage may be disabled by the browser.
    }
  }

  function persist() {
    try {
      const storage = getStorage();
      if (!storage) return;
      const value = JSON.stringify([...checkpoints]);
      storage.setItem(STORAGE_KEY, value);
      storageValue = value;
    } catch {}
  }

  function read(videoId) {
    refresh();
    const key = keyFor(videoId);
    const checkpoint = checkpoints.get(key);
    if (!checkpoint || now() - checkpoint.savedAt > CHECKPOINT_AGE_MS) return null;
    return { key, checkpoint };
  }

  function save(videoId, progressMs) {
    const key = keyFor(videoId);
    if (!key || !Number.isSafeInteger(progressMs) || progressMs < 0) return;
    refresh();
    const id = globalThis.crypto.getRandomValues(new Uint32Array(4)).join("-");
    const checkpoint = { id, progressMs, savedAt: now() };
    checkpoints.delete(key);
    checkpoints.set(key, checkpoint);
    if (checkpoints.size > MAX_CHECKPOINTS) checkpoints.delete(checkpoints.keys().next().value);
    persist();
    return { key, checkpoint };
  }

  function acknowledge({ key, checkpoint }) {
    // An older document can resume while sharing session storage with a newer one.
    refresh();
    const current = checkpoints.get(key);
    if (!current) return;
    const matches = current.id || checkpoint.id ? current.id === checkpoint.id
      : current.progressMs === checkpoint.progressMs && current.savedAt === checkpoint.savedAt;
    if (!matches) return;
    checkpoints.delete(key);
    persist();
  }

  return { read, save, acknowledge };
}
