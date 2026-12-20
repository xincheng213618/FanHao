export function createWorkActions({
  api,
  beginFavoriteUi,
  matchesLoadedFavorite = () => false,
  onCollectionStateChanged = () => {},
  renderFavoriteFolderControls,
  renderStatsForWorks,
  renderWorks,
  showError = (message) => globalThis.alert?.(message),
  state
}) {
  const favoriteWrites = new Map();
  const directFavoriteWrites = new Set();
  const isFavoritePending = (workId) => favoriteWrites.has(String(workId)) || directFavoriteWrites.has(String(workId));
  const favoriteFolderWrites = new Set();
  const isFavoriteFolderPending = (workId) => favoriteFolderWrites.has(String(workId)) || directFavoriteWrites.has(String(workId));
  let summaryRevision = 0;

  function applyFavoriteSummary(data, started, alreadyConfirmed = false) {
    const overlapped = started !== summaryRevision;
    summaryRevision += 1;
    if (alreadyConfirmed) return false;
    // Receipts have no server sequence. When two writes overlap, their item
    // results are usable but neither arrival order proves the latest counts.
    if (overlapped && state.activeView === "favorites") return true;
    state.favoriteFolders = data.folders || state.favoriteFolders;
    if (state.library) state.library.user = data.user;
    return false;
  }

  async function toggleFavorite(workId, control = null) {
    const writeKey = String(workId);
    if (isFavoritePending(writeKey)) return null;
    const write = { confirmedFolder: null, folders: state.favoriteFolders, started: summaryRevision };
    favoriteWrites.set(writeKey, write);
    let released = false;
    const releaseOnce = () => {
      if (released) return;
      released = true;
      favoriteWrites.delete(writeKey);
    };
    let ui;
    try {
      const snapshot = captureFavoriteSnapshot(workId);
      const optimisticFavorite = !snapshot.works[0]?.favorite;
      ui = beginFavoriteUi?.({ workId, control, syncControl: syncFavoriteControl, showError });

      if (control) {
        updateWorkFavorite(workId, optimisticFavorite);
        syncFavoriteControl(control, optimisticFavorite, true);
      }

      try {
        const operationId = Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, "0")).join("");
        const data = await api(`/api/favorites/${encodeURIComponent(workId)}`, { method: "POST", body: { operationId } });
        if (typeof data?.favorite !== "boolean") throw new Error("服务未返回收藏状态，请刷新确认。");
        // The server can finish the toggle before its response arrives. A
        // subsequent read or move can already show that change and later ones.
        const moved = data.favorite && write.confirmedFolder;
        const alreadyLoaded = state.favoriteFolders !== write.folders && matchesLoadedFavorite(workId, data.favorite);
        const refreshCounts = applyFavoriteSummary(data, write.started, Boolean(moved) || alreadyLoaded);
        const folder = moved || (alreadyLoaded ? null : data.favoriteFolder);
        updateWorkFavorite(workId, data.favorite, folder);
        if (control) syncFavoriteControl(control, data.favorite, false);

        let removedWorkIds = [];
        if (state.activeView === "favorites" && !data.favorite) {
          removedWorkIds = [...new Set(state.works.filter((work) => work.id === workId).map((work) => String(work.id)))];
          state.works = state.works.filter((work) => work.id !== workId);
        }
        releaseOnce();
        onCollectionStateChanged({ removedWorkIds, refreshCounts });
        const favoriteFolderId = data.favorite ? folder?.folderId
          : write.confirmedFolder?.folderId || snapshot.works[0]?.favoriteFolderId;
        if (ui?.settle({ error: null, removedWorkIds, favorite: data.favorite, favoriteFolderId }) !== true) {
          if (state.activeView === "favorites") {
            renderStatsForWorks(state.works);
            renderFavoriteFolderControls();
          }
          renderWorks(state.activeView === "favorites" ? "还没有收藏。" : "没有匹配的作品。");
        }
        return data;
      } catch (error) {
        restoreFavoriteSnapshot(snapshot, write.confirmedFolder);
        if (control) syncFavoriteControl(control, snapshot.works[0]?.favorite, false);
        releaseOnce();
        if (ui?.settle({ error }) !== true) {
          renderWorks(state.activeView === "favorites" ? "还没有收藏。" : "没有匹配的作品。");
          showError(error.message);
        }
        return null;
      }
    } finally {
      releaseOnce();
      if (control && !isFavoritePending(writeKey)) {
        control.disabled = false;
        control.classList?.remove("pending");
      }
      ui?.finish();
    }
  }

  async function moveFavoriteToFolder(work, folderId, control) {
    if (isFavoriteFolderPending(work.id)) return null;
    const previous = work.favoriteFolderId || "default";
    const started = summaryRevision;
    const ui = beginFavoriteUi?.({ workId: work.id, control, syncControl: syncFavoriteControl, showError, kind: "folder", requestedFolderId: folderId });
    favoriteFolderWrites.add(String(work.id));
    control.disabled = true;
    try {
      const data = await api(`/api/favorites/${encodeURIComponent(work.id)}/folder`, { method: "PUT", body: { folderId } });
      const refreshCounts = applyFavoriteSummary(data, started);
      updateWorkFavoriteFolder(work.id, data.favorite);
      // A failed membership toggle must preserve a separate confirmed move.
      const pendingToggle = favoriteWrites.get(String(work.id));
      if (pendingToggle && data.favorite?.folderId) pendingToggle.confirmedFolder = data.favorite;

      let removedWorkIds = [];
      if (state.activeView === "favorites" && state.selectedFavoriteFolderId !== "all" && data.favorite.folderId !== state.selectedFavoriteFolderId) {
        removedWorkIds = [...new Set(state.works.filter((item) => item.id === work.id).map((item) => String(item.id)))];
        state.works = state.works.filter((item) => item.id !== work.id);
      }
      onCollectionStateChanged({ removedWorkIds, refreshCounts });
      favoriteFolderWrites.delete(String(work.id));
      if (ui?.settle({ error: null, removedWorkIds, favoriteFolderId: data.favorite.folderId }) !== true) {
        renderStatsForWorks(state.works);
        renderFavoriteFolderControls();
        renderWorks("还没有收藏。");
      }
      return data;
    } catch (error) {
      control.value = previous;
      favoriteFolderWrites.delete(String(work.id));
      if (ui?.settle({ error }) !== true) showError(error.message);
      return null;
    } finally {
      favoriteFolderWrites.delete(String(work.id));
      control.disabled = false;
      ui?.finish();
    }
  }

  async function removeFavorites(workIds) {
    const ids = new Set(workIds.map(String));
    for (const id of ids) {
      if (isFavoritePending(id) || isFavoriteFolderPending(id)) throw new Error("有选中的作品正在更新收藏，请稍后重试");
    }
    for (const id of ids) directFavoriteWrites.add(id);
    let data, removedWorkIds = [];
    try {
      data = await api("/api/favorites/batch-remove", { method: "PUT", body: { workIds: [...ids] } });
      if (data.ok !== true || !Array.isArray(data.workIds) || data.workIds.length !== ids.size
        || new Set(data.workIds).size !== ids.size || data.workIds.some(id => !ids.has(id))) {
        throw new Error("未收到批量取消收藏结果，请重试");
      }
      const cleared = { favorite: false, favoriteFolderId: "", favoriteFolderName: "" };
      for (const work of state.works) {
        if (ids.has(String(work.id))) Object.assign(work, cleared);
      }
      if (state.activeView === "favorites") {
        removedWorkIds = state.works.filter(work => ids.has(String(work.id))).map(work => String(work.id));
        state.works = state.works.filter(work => !ids.has(String(work.id)));
      }
      state.favoriteFolders = data.folders || state.favoriteFolders;
      if (state.library) state.library.user = data.user;
      summaryRevision += 1;
    } finally {
      for (const id of ids) directFavoriteWrites.delete(id);
    }
    onCollectionStateChanged({ removedWorkIds });
    return { ...data, removedWorkIds };
  }

  function updateWorkFavorite(workId, favorite, favoriteFolder = null) {
    for (const work of state.works) {
      if (work.id !== workId) continue;
      work.favorite = favorite;
      if (favorite && favoriteFolder) {
        work.favoriteFolderId = favoriteFolder.folderId;
        work.favoriteFolderName = favoriteFolder.folderName;
      }
      if (!favorite) {
        work.favoriteFolderId = "";
        work.favoriteFolderName = "";
      }
    }
  }

  function updateWorkFavoriteFolder(workId, favoriteFolder) {
    for (const work of state.works) {
      if (work.id !== workId) continue;
      work.favoriteFolderId = favoriteFolder.folderId;
      work.favoriteFolderName = favoriteFolder.folderName;
    }
  }

  function captureFavoriteSnapshot(workId) {
    return {
      works: state.works
        .filter((work) => work.id === workId)
        .map((work) => ({ work, ...pickFavoriteState(work) }))
    };
  }

  function restoreFavoriteSnapshot(snapshot, confirmedFolder) {
    for (const item of snapshot.works) Object.assign(item.work, pickFavoriteState(item, confirmedFolder));
  }

  // Search results may span people. Send only confirmed work IDs to the
  // individual file endpoint and never retry an ambiguous write.
  async function deleteSearchLocalFiles(works, { isCurrent, onProgress }) {
    const failed = [];
    const cleared = new Set();
    for (const [index, work] of works.entries()) {
      if (!isCurrent()) break;
      const id = String(work.id);
      onProgress(index, works.length);
      if (cleared.has(id)) continue;
      try {
        const result = await api(`/api/works/${encodeURIComponent(id)}/local-files/delete`, { method: "POST" });
        if (result?.ok !== true || result.deleted !== true || String(result.work?.id) !== id || !result.work.missingLocal) {
          throw new Error("未收到有效的删除结果，请核对本地文件");
        }
        for (const clearedId of result.clearedWorkIds || []) cleared.add(String(clearedId));
      } catch (error) {
        failed.push(`${work.title || id}：${error.message || "请核对本地文件"}`);
        if (error.code === "ACCOUNT_CHANGED" || error.status === 401 || error.status === 403) {
          for (const remaining of works.slice(index + 1)) {
            if (!cleared.has(String(remaining.id))) failed.push(`${remaining.title || remaining.id}：权限不足，未执行删除`);
          }
          break;
        }
      }
    }
    return failed;
  }

  return { deleteSearchLocalFiles, isFavoriteFolderPending, isFavoritePending, moveFavoriteToFolder, removeFavorites, syncFavoriteControl, toggleFavorite };
}

function pickFavoriteState(work, confirmedFolder) {
  const folder = work?.favorite ? confirmedFolder : null;
  return {
    favorite: Boolean(work?.favorite),
    favoriteFolderId: folder?.folderId ?? work?.favoriteFolderId ?? "",
    favoriteFolderName: folder?.folderName ?? work?.favoriteFolderName ?? ""
  };
}

function syncFavoriteControl(control, favorite, pending) {
  const label = favorite ? "取消收藏" : "收藏";
  control.disabled = pending;
  control.classList?.toggle("active", favorite);
  control.classList?.toggle("pending", pending);
  control.title = label;
  control.setAttribute?.("aria-label", pending ? `${label}中` : label);
}
