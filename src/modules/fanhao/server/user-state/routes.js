export async function routeUserStateApi(req, res, url, deps) {
  const {
    collectionQueryService,
    favoriteStateService,
    library,
    notFound,
    playbackProgressService,
    readJsonBody,
    resolvePlayableVideoFile,
    sendJson
  } = deps;

  if (url.pathname === "/api/favorites" && req.method === "GET") {
    sendJson(res, 200, collectionQueryService.favoritesPayload(url));
    return true;
  }

  if (url.pathname === "/api/favorites/batch-move" && req.method === "PUT") {
    try {
      const body = await readJsonBody(req);
      const result = favoriteStateService.moveFavoritesToFolder(body?.workIds, body?.folderId);
      sendJson(res, 200, { ok: true, ...result, folders: favoriteStateService.publicFavoriteFolders() });
    } catch (error) {
      const status = error.statusCode || 500;
      sendJson(res, status, { error: status < 500 ? error.message : "批量移动失败，请重试" });
    }
    return true;
  }

  if (url.pathname === "/api/favorites/batch-remove" && req.method === "PUT") {
    try {
      const body = await readJsonBody(req);
      const result = favoriteStateService.removeFavorites(body?.workIds);
      sendJson(res, 200, { ok: true, ...result, folders: favoriteStateService.publicFavoriteFolders(), user: playbackProgressService.userStateSummary() });
    } catch (error) {
      const status = error.statusCode || 500;
      sendJson(res, status, { error: status < 500 ? error.message : "批量取消收藏失败，请重试" });
    }
    return true;
  }

  if (url.pathname === "/api/favorite-folders" && req.method === "GET") {
    sendJson(res, 200, { folders: favoriteStateService.publicFavoriteFolders() });
    return true;
  }

  if (url.pathname === "/api/favorite-folders" && req.method === "POST") {
    const body = await readJsonBody(req);
    try {
      const folder = favoriteStateService.createFavoriteFolder(body.name);
      sendJson(res, 200, {
        ok: true,
        folder: { ...folder, count: favoriteStateService.favoriteFolderCounts().get(folder.id) || 0 },
        folders: favoriteStateService.publicFavoriteFolders(),
        user: playbackProgressService.userStateSummary()
      });
    } catch (error) {
      const status = error.statusCode || 503;
      sendJson(res, status, { error: status < 500 ? error.message || "创建收藏夹失败" : "创建收藏夹失败，请重试" });
    }
    return true;
  }

  if (url.pathname === "/api/history" && req.method === "GET") {
    sendJson(res, 200, collectionQueryService.historyPayload(url));
    return true;
  }

  const mergeFolderMatch = /^\/api\/favorite-folders\/([^/]+)\/merge$/.exec(url.pathname);
  if (mergeFolderMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const result = favoriteStateService.mergeFavoriteFolder(decodeURIComponent(mergeFolderMatch[1]), body?.destinationId, {
        sourceCreatedAt: body?.sourceCreatedAt, destinationCreatedAt: body?.destinationCreatedAt
      });
      sendJson(res, 200, { ok: true, ...result, folders: favoriteStateService.publicFavoriteFolders(), user: playbackProgressService.userStateSummary() });
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.statusCode || 500;
      sendJson(res, status, { error: status < 500 ? error.message : "合并收藏夹失败，请重试" });
    }
    return true;
  }

  const managedFolderMatch = /^\/api\/favorite-folders\/([^/]+)$/.exec(url.pathname);
  if (managedFolderMatch && ["PATCH", "DELETE"].includes(req.method)) {
    try {
      const body = await readJsonBody(req);
      const folderId = decodeURIComponent(managedFolderMatch[1]);
      const result = req.method === "PATCH"
        ? { folder: favoriteStateService.renameFavoriteFolder(folderId, body?.name) }
        : favoriteStateService.deleteFavoriteFolder(folderId);
      sendJson(res, 200, { ok: true, ...result, folders: favoriteStateService.publicFavoriteFolders(), user: playbackProgressService.userStateSummary() });
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.statusCode || 500;
      sendJson(res, status, { error: status < 500 ? error.message : "保存收藏夹失败，请重试" });
    }
    return true;
  }

  const favoriteFolderMatch = /^\/api\/favorites\/([^/]+)\/folder$/.exec(url.pathname);
  if (favoriteFolderMatch && req.method === "PUT") {
    const workId = decodeURIComponent(favoriteFolderMatch[1]);
    if (!library.worksById.has(workId)) {
      notFound(res);
      return true;
    }

    const body = await readJsonBody(req);
    try {
      const favorite = favoriteStateService.moveFavoriteToFolder(workId, body.folderId);
      sendJson(res, 200, {
        ok: true,
        workId,
        favorite,
        folders: favoriteStateService.publicFavoriteFolders(),
        user: playbackProgressService.userStateSummary()
      });
    } catch (error) {
      const status = error.statusCode || 503;
      sendJson(res, status, { error: status < 500 ? error.message || "移动收藏夹失败" : "移动收藏夹失败，请重试" });
    }
    return true;
  }

  const favoriteMatch = /^\/api\/favorites\/([^/]+)$/.exec(url.pathname);
  if (favoriteMatch && req.method === "PUT") {
    try {
      const workId = decodeURIComponent(favoriteMatch[1]);
      if (!library.worksById.has(workId)) {
        notFound(res);
        return true;
      }
      const body = await readJsonBody(req);
      const result = favoriteStateService.saveFavoriteToFolder(workId, body?.folderId);
      sendJson(res, 200, { ok: true, ...result, user: playbackProgressService.userStateSummary() });
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.statusCode || 500;
      sendJson(res, status, { error: status < 500 ? error.message : "收藏保存失败，请重试" });
    }
    return true;
  }

  if (favoriteMatch && req.method === "POST") {
    const workId = decodeURIComponent(favoriteMatch[1]);
    if (!library.worksById.has(workId)) {
      notFound(res);
      return true;
    }

    const body = await readJsonBody(req);
    let result;
    try {
      result = favoriteStateService.toggleFavorite(workId, body);
    } catch (error) {
      const status = error.statusCode || 503;
      sendJson(res, status, { error: status < 500 ? error.message || "收藏操作失败" : "收藏保存失败，请重试" });
      return true;
    }
    sendJson(res, 200, { ...result, user: playbackProgressService.userStateSummary() });
    return true;
  }

  const progressMatch = /^\/api\/progress\/([^/]+)$/.exec(url.pathname);
  if (progressMatch && req.method === "POST") {
    const videoId = decodeURIComponent(progressMatch[1]);
    const file = resolvePlayableVideoFile(videoId);
    if (!file || file.type !== "video") {
      notFound(res);
      return true;
    }

    const galleryId = file.galleryMedia === true ? file.id : null;
    const checkpoint = req.headers?.["x-fanhao-progress-checkpoint"];
    await playbackProgressService.withVideoProgressWrite({ accountId: req.authenticatedUser?.id, videoId, galleryId, checkpoint }, async save => {
      const body = await readJsonBody(req);
      try {
        sendJson(res, 200, { ok: true, ...save(body), user: playbackProgressService.userStateSummary() });
      } catch (error) {
        const status = error.statusCode || 400;
        sendJson(res, status, { error: status < 500 ? error.message || "播放进度无效" : "播放进度保存失败，请重试" });
      }
    });
    return true;
  }

  return false;
}
