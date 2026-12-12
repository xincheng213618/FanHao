import { sendMusicPublicError } from "./public-errors.js";

export async function routeMusicApi(req, res, url, deps) {
  const { musicStore, notFound, readJsonBody, requireLocalAdmin, sendJson } = deps;

  if (url.pathname === "/api/music/summary" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.summary());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "音乐概览读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/facets" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.facets());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "音乐筛选信息读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/report" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.report());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "听歌报告读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/suggest" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.suggest(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "搜索联想读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/lyrics/search" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.searchLyrics(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌词搜索失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/artists" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listArtists(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌手列表读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/albums" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listAlbums(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "专辑列表读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/tracks" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listTracks(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌曲列表读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/history" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listHistory(url));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "最近播放读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/history" && req.method === "DELETE") {
    try {
      sendJson(res, 200, musicStore.clearHistory());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "清空最近播放失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/playlists" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listPlaylists());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌单列表读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/smart-playlists" && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.listSmartPlaylists());
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "智能歌单列表读取失败");
    }
    return true;
  }

  const smartPlaylistMatch = /^\/api\/music\/smart-playlists\/([^/]+)$/.exec(url.pathname);
  if (smartPlaylistMatch && req.method === "GET") {
    try {
      const data = musicStore.smartPlaylistDetail(decodeURIComponent(smartPlaylistMatch[1]), url);
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "智能歌单详情读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/playlists" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, musicStore.createPlaylist(body || {}, { accountId: req.authenticatedUser?.id }));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "创建歌单失败");
    }
    return true;
  }

  const playlistCreationReceiptMatch = /^\/api\/music\/playlists\/creation-receipts\/([^/]*)$/.exec(url.pathname);
  if (playlistCreationReceiptMatch && req.method === "GET") {
    try {
      sendJson(res, 200, musicStore.playlistCreationReceipt(playlistCreationReceiptMatch[1], { accountId: req.authenticatedUser?.id }));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌单创建回执读取失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/playlists/import-m3u" && req.method === "POST") {
    if (!requireLocalAdmin(req, res)) return true;
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, musicStore.importM3uPlaylist(body || {}, { accountId: req.authenticatedUser?.id }));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "导入 M3U 歌单失败");
    }
    return true;
  }

  if (url.pathname === "/api/music/rescan" && req.method === "POST") {
    if (!requireLocalAdmin(req, res)) return true;
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await musicStore.scan(body || {}));
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "音乐目录扫描失败");
    }
    return true;
  }

  const progressClockMatch = /^\/api\/music\/tracks\/([^/]+)\/progress-clock$/.exec(url.pathname);
  if (progressClockMatch && req.method === "GET") {
    try {
      const clock = musicStore.progressClock(decodeURIComponent(progressClockMatch[1]));
      if (!clock) notFound(res);
      else sendJson(res, 200, clock);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "播放进度时钟读取失败");
    }
    return true;
  }

  const progressSessionMatch = /^\/api\/music\/tracks\/([^/]+)\/progress-session$/.exec(url.pathname);
  if (progressSessionMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const session = musicStore.claimProgressSession(decodeURIComponent(progressSessionMatch[1]), body || {});
      if (!session) notFound(res);
      else sendJson(res, 200, session);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "播放进度会话获取失败");
    }
    return true;
  }

  const progressMatch = /^\/api\/music\/tracks\/([^/]+)\/progress$/.exec(url.pathname);
  if (progressMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const outcome = musicStore.saveProgressOutcome(decodeURIComponent(progressMatch[1]), body || {});
      if (!outcome) {
        notFound(res);
        return true;
      }
      const fenced = ["progressSessionId", "progressSessionStartedAt", "progressSequence", "playedReportId", "playedReportStartedAt"].some(field => Object.hasOwn(body || {}, field));
      sendJson(res, 200, { ok: true, track: outcome.track, ...(fenced ? { progressApplied: outcome.progressApplied, playedApplied: outcome.playedApplied } : {}) });
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "播放进度保存失败");
    }
    return true;
  }

  const favoriteMatch = /^\/api\/music\/tracks\/([^/]+)\/favorite$/.exec(url.pathname);
  if (favoriteMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const track = musicStore.toggleFavorite(decodeURIComponent(favoriteMatch[1]), body || {});
      if (!track) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, { ok: true, track });
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "收藏歌曲失败");
    }
    return true;
  }

  const ratingMatch = /^\/api\/music\/tracks\/([^/]+)\/rating$/.exec(url.pathname);
  if (ratingMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const track = musicStore.setRating(decodeURIComponent(ratingMatch[1]), body || {});
      if (!track) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, { ok: true, track });
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "评分保存失败");
    }
    return true;
  }

  const playlistTrackMatch = /^\/api\/music\/playlists\/([^/]+)\/tracks$/.exec(url.pathname);
  if (playlistTrackMatch && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const playlistId = decodeURIComponent(playlistTrackMatch[1]);
      if (body && Object.hasOwn(body, "trackIds")) {
        const receipt = musicStore.addTracksToPlaylist(playlistId, body.trackIds);
        if (receipt) sendJson(res, 200, receipt);
        else notFound(res);
        return true;
      }
      const trackId = String(body?.trackId || body?.track_id || "").trim();
      if (!trackId) {
        sendJson(res, 400, { error: "缺少歌曲 ID" });
        return true;
      }
      const data = musicStore.addToPlaylist(playlistId, trackId, {
        receiptOnly: url.searchParams.get("return") === "receipt"
      });
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "加入歌单失败");
    }
    return true;
  }

  const playlistTrackOrderMatch = /^\/api\/music\/playlists\/([^/]+)\/tracks\/order$/.exec(url.pathname);
  if (playlistTrackOrderMatch && (req.method === "PUT" || req.method === "PATCH")) {
    try {
      const body = await readJsonBody(req);
      const data = musicStore.reorderPlaylist(decodeURIComponent(playlistTrackOrderMatch[1]), body || {}, {
        receiptOnly: url.searchParams.get("return") === "receipt"
      });
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌单排序保存失败");
    }
    return true;
  }

  const playlistTrackBatchRemove = /^\/api\/music\/playlists\/([^/]+)\/tracks\/remove$/.exec(url.pathname);
  if (playlistTrackBatchRemove && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const receipt = musicStore.removeTracksFromPlaylist(decodeURIComponent(playlistTrackBatchRemove[1]), body?.trackIds);
      if (receipt) sendJson(res, 200, receipt);
      else notFound(res);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "移出歌单失败");
    }
    return true;
  }

  const playlistTrackDeleteMatch = /^\/api\/music\/playlists\/([^/]+)\/tracks\/([^/]+)$/.exec(url.pathname);
  if (playlistTrackDeleteMatch && req.method === "DELETE") {
    try {
      const playlistId = decodeURIComponent(playlistTrackDeleteMatch[1]);
      const trackId = decodeURIComponent(playlistTrackDeleteMatch[2]);
      const data = musicStore.removeFromPlaylist(playlistId, trackId, {
        receiptOnly: url.searchParams.get("return") === "receipt"
      });
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "移出歌单失败");
    }
    return true;
  }

  const playlistExportMatch = /^\/api\/music\/playlists\/([^/]+)\/export\.m3u8?$/.exec(url.pathname);
  if (playlistExportMatch && (req.method === "GET" || req.method === "HEAD")) {
    try {
      const data = musicStore.playlistM3u(decodeURIComponent(playlistExportMatch[1]), {
        pathMode: url.searchParams.get("path")
      });
      if (!data) {
        notFound(res);
        return true;
      }
      const body = data.content || "";
      res.writeHead(200, {
        "Content-Type": "audio/x-mpegurl; charset=utf-8",
        "Content-Length": Buffer.byteLength(body, "utf8"),
        "Content-Disposition": attachmentDisposition(data.fileName),
        "Cache-Control": "no-store"
      });
      if (req.method === "HEAD") res.end();
      else res.end(body, "utf8");
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌单导出失败");
    }
    return true;
  }

  const playlistMatch = /^\/api\/music\/playlists\/([^/]+)$/.exec(url.pathname);
  if (playlistMatch && req.method === "GET") {
    try {
      const data = musicStore.playlistDetail(decodeURIComponent(playlistMatch[1]));
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌单读取失败");
    }
    return true;
  }

  if (playlistMatch && req.method === "DELETE") {
    try {
      const data = musicStore.deletePlaylist(decodeURIComponent(playlistMatch[1]));
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "删除歌单失败");
    }
    return true;
  }

  if (playlistMatch && (req.method === "PUT" || req.method === "PATCH")) {
    try {
      const body = await readJsonBody(req);
      const data = musicStore.updatePlaylist(decodeURIComponent(playlistMatch[1]), body || {});
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "更新歌单失败");
    }
    return true;
  }

  const trackMatch = /^\/api\/music\/tracks\/([^/]+)$/.exec(url.pathname);
  if (trackMatch && req.method === "GET") {
    try {
      const data = musicStore.trackDetail(decodeURIComponent(trackMatch[1]), url);
      if (!data) {
        notFound(res);
        return true;
      }
      sendJson(res, 200, data);
    } catch (error) {
      sendMusicPublicError(res, sendJson, error, "歌曲详情读取失败");
    }
    return true;
  }

  return false;
}

function attachmentDisposition(fileName) {
  const name = String(fileName || "playlist.m3u8").replace(/[\\/\u0000-\u001f]/g, "_");
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "playlist.m3u8";
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
