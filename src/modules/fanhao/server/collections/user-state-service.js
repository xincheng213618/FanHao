import fs from "node:fs";
import { randomUUID } from "node:crypto";

export const FAVORITE_TOGGLE_RECEIPT_LIMIT = 256;
export const FAVORITE_TOGGLE_OPERATION_ID = /^[0-9a-f]{32}$/u;

export function normalizeFavoriteToggleReceipts(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(-FAVORITE_TOGGLE_RECEIPT_LIMIT).filter(entry => Array.isArray(entry) && entry.length === 3
    && typeof entry[0] === "string" && FAVORITE_TOGGLE_OPERATION_ID.test(entry[0])
    && typeof entry[1] === "string" && entry[1] !== ""
    && typeof entry[2] === "string" && entry[2].length <= 96);
}

export function createUserStateService({
  defaultFavoriteFolderId = "default",
  defaultFavoriteFolderName = "默认收藏",
  ensureDataDir,
  statePath,
  warn = console.warn
}) {
  let stateRevision = 0;
  let coverRevision = 0;
  let coverSnapshot = "{}";
  const state = emptyState();

  function emptyState() {
    return {
      version: 2,
      favoriteFolders: {
        [defaultFavoriteFolderId]: {
          name: defaultFavoriteFolderName,
          createdAt: ""
        }
      },
      favorites: {},
      manualCovers: {},
      progress: {}
    };
  }

  function replaceState(nextState) {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, nextState);
    stateRevision += 1;
    updateCoverRevision();
    return state;
  }

  function cleanFavoriteFolderName(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 32);
  }

  function defaultFavoriteFolders() {
    return {
      [defaultFavoriteFolderId]: {
        name: defaultFavoriteFolderName,
        createdAt: ""
      }
    };
  }

  function normalizeFavoriteFolders(value) {
    const folders = defaultFavoriteFolders();
    if (!value || typeof value !== "object") return folders;

    for (const [rawId, rawFolder] of Object.entries(value)) {
      const id = String(rawId || "").trim();
      if (!id || id.length > 96) continue;
      const folder = rawFolder && typeof rawFolder === "object" ? rawFolder : {};
      const name = cleanFavoriteFolderName(folder.name) || (id === defaultFavoriteFolderId ? defaultFavoriteFolderName : "");
      if (!name) continue;
      folders[id] = {
        name,
        createdAt: String(folder.createdAt || "")
      };
    }

    folders[defaultFavoriteFolderId].name = folders[defaultFavoriteFolderId].name || defaultFavoriteFolderName;
    return folders;
  }

  function normalizeFavoriteFolderId(value, folders = state.favoriteFolders) {
    const id = String(value || "").trim();
    return id && folders?.[id] ? id : defaultFavoriteFolderId;
  }

  function normalizeFavoriteRecord(value, folders = state.favoriteFolders) {
    const record = value && typeof value === "object" ? value : {};
    return {
      createdAt: String(record.createdAt || ""),
      folderId: normalizeFavoriteFolderId(record.folderId, folders)
    };
  }

  function normalizeFavorites(value, folders = state.favoriteFolders) {
    const favorites = {};
    if (!value || typeof value !== "object") return favorites;
    for (const [workId, favorite] of Object.entries(value)) {
      if (!workId) continue;
      favorites[workId] = normalizeFavoriteRecord(favorite, folders);
    }
    return favorites;
  }

  function normalizeManualCoverRecord(value) {
    const record = value && typeof value === "object" ? value : { imageId: value };
    const imageId = String(record.imageId || "").trim();
    if (!imageId || imageId.length > 1024) return null;
    return {
      imageId,
      updatedAt: String(record.updatedAt || "")
    };
  }

  function normalizeManualCovers(value) {
    const covers = {};
    if (!value || typeof value !== "object") return covers;
    for (const [workId, cover] of Object.entries(value)) {
      const id = String(workId || "").trim();
      const record = normalizeManualCoverRecord(cover);
      if (!id || !record) continue;
      covers[id] = record;
    }
    return covers;
  }

  function load() {
    try {
      if (!fs.existsSync(statePath)) {
        replaceState(emptyState());
        return state;
      }

      const data = JSON.parse(fs.readFileSync(statePath, "utf8"));
      const favoriteFolders = normalizeFavoriteFolders(data.favoriteFolders);
      const favoriteToggleReceipts = normalizeFavoriteToggleReceipts(data.favoriteToggleReceipts);
      replaceState({
        version: 2,
        favoriteFolders,
        favorites: normalizeFavorites(data.favorites, favoriteFolders),
        ...(favoriteToggleReceipts.length ? { favoriteToggleReceipts } : {}),
        manualCovers: normalizeManualCovers(data.manualCovers),
        progress: data.progress && typeof data.progress === "object" ? data.progress : {}
      });
    } catch (error) {
      warn("[state]", error.message);
      replaceState(emptyState());
    }
    return state;
  }

  function save(options = {}) {
    let writeError;
    try {
      writeStateAtomically();
    } catch (error) {
      if (options.strict) throw error;
      writeError = error;
    }
    // Best-effort callers still publish the current in-memory revision when
    // storage fails. The prior on-disk snapshot remains available on restart.
    stateRevision += 1;
    updateCoverRevision();
    if (writeError) warn("[state]", writeError.message);
    return state;
  }

  function writeStateAtomically() {
    const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      ensureDataDir();
      fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), { encoding: "utf8", flag: "wx" });
      fs.renameSync(temporaryPath, statePath);
    } catch (error) {
      try { fs.unlinkSync(temporaryPath); }
      catch (cleanupError) { if (cleanupError.code !== "ENOENT") warn("[state-cleanup]", cleanupError.message); }
      throw error;
    }
  }

  function revision() {
    return stateRevision;
  }

  function updateCoverRevision() {
    const next = JSON.stringify(state.manualCovers || {});
    if (next !== coverSnapshot) { coverSnapshot = next; coverRevision += 1; }
  }

  function manualCoverRevision() { return coverRevision; }

  return {
    cleanFavoriteFolderName,
    defaultFavoriteFolderId,
    defaultFavoriteFolderName,
    defaultFavoriteFolders,
    emptyState,
    load,
    manualCoverRevision,
    normalizeFavoriteFolderId,
    normalizeFavoriteFolders,
    normalizeFavoriteRecord,
    normalizeFavorites,
    normalizeManualCoverRecord,
    normalizeManualCovers,
    revision,
    save,
    state
  };
}
