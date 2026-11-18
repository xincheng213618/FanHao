const STORAGE_KEY = "fanhao.shortVideo.pendingWatchSeeks.v1";
const MAX_CHECKPOINTS = 32;
const CHECKPOINT_AGE_MS = 5 * 60_000;

export function createShortVideoWatchSeekCheckpoint({
  getAccount, getStorage = () => globalThis.sessionStorage, now = Date.now
}) {
  const checkpoints = new Map();
  let loaded = false;

  function keyFor(videoId) {
    let account;
    try { account = getAccount(); } catch { return null; }
    return account?.owner && videoId ? JSON.stringify([account.owner, account.revision, videoId]) : null;
  }

  function load() {
    if (loaded) return;
    loaded = true;
    try {
      const rows = JSON.parse(getStorage()?.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(rows)) return;
      for (const row of rows.slice(-MAX_CHECKPOINTS)) {
        const checkpoint = row?.[1];
        if (typeof row?.[0] === "string" && Number.isSafeInteger(checkpoint?.progressMs)
          && checkpoint.progressMs >= 0 && Number.isFinite(checkpoint.savedAt)) {
          checkpoints.set(row[0], checkpoint);
        }
      }
    } catch {
      // Session storage may be disabled by the browser.
    }
  }

  function persist() {
    try { getStorage()?.setItem(STORAGE_KEY, JSON.stringify([...checkpoints])); } catch {}
  }

  function read(videoId) {
    load();
    const key = keyFor(videoId);
    const checkpoint = checkpoints.get(key);
    if (!checkpoint || now() - checkpoint.savedAt > CHECKPOINT_AGE_MS) return null;
    return { key, checkpoint };
  }

  function save(videoId, progressMs) {
    const key = keyFor(videoId);
    if (!key || !Number.isSafeInteger(progressMs) || progressMs < 0) return;
    load();
    checkpoints.delete(key);
    checkpoints.set(key, { progressMs, savedAt: now() });
    if (checkpoints.size > MAX_CHECKPOINTS) checkpoints.delete(checkpoints.keys().next().value);
    persist();
  }

  function acknowledge({ key, checkpoint }) {
    if (checkpoints.get(key) !== checkpoint) return;
    checkpoints.delete(key);
    persist();
  }

  return { read, save, acknowledge };
}
