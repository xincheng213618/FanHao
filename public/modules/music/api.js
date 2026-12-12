// 音乐模块纯 HTTP 客户端。
// 把 music-page.js 里散落的 api(...) 调用集中为命名方法，便于复用与单测。
// 不触碰 DOM、不持有状态；只依赖宿主注入的 api(path, options) 包装器。

import { readWithTimeout } from "../../js/read-timeout.js";

export function newPlaylistCreationKey() {
  return crypto.getRandomValues(new Uint32Array(4)).join("-");
}

/**
 * @param {(path: string, options?: object) => Promise<any>} api 宿主 fetch 包装器
 * @returns 命名 API 方法集合
 */
export function createMusicApi(api) {
  // A timed-out read still belongs to the current selection. Abort only
  // its transport so the owning list or song can present its retry state.
  const get = (path, parentSignal, options) => readWithTimeout(new AbortController(),
    signal => api(path, { ...options, signal }), { parentSignal, timeoutMessage: "音乐读取超时，请重试" });
  const send = (path, method, body, signal) =>
    api(path, { method, body, ...(signal ? { signal } : {}) });

  return {
    getTracks(params, signal) {
      const qs = params instanceof URLSearchParams ? params.toString() : String(params || "");
      return get(`/api/music/tracks?${qs}`, signal);
    },
    getHome(signal) {
      const params = new URLSearchParams();
      params.set("limit", "80");
      params.set("sort", "played");
      return get(`/api/music/tracks?${params}`, signal);
    },
    getArtists(params, signal) {
      const qs = params instanceof URLSearchParams ? params.toString() : String(params || "");
      return get(`/api/music/artists?${qs}`, signal);
    },
    getAlbums(params, signal) {
      const qs = params instanceof URLSearchParams ? params.toString() : String(params || "");
      return get(`/api/music/albums?${qs}`, signal);
    },
    getHistory(limit = 120, signal) {
      return get(`/api/music/history?limit=${limit}`, signal);
    },
    getPlaylist(id, signal) {
      return get(`/api/music/playlists/${encodeURIComponent(id)}`, signal);
    },
    getSmartPlaylist(id, params, signal) {
      const qs = params instanceof URLSearchParams ? params.toString() : String(params || "");
      return get(`/api/music/smart-playlists/${encodeURIComponent(id)}?${qs}`, signal);
    },
    getReport(signal) {
      return get("/api/music/report", signal);
    },
    getTrack(id, params, signal) {
      const qs = params instanceof URLSearchParams ? params.toString() : String(params || "");
      return get(`/api/music/tracks/${encodeURIComponent(id)}?${qs}`, signal);
    },
    getProgressClock(id, signal) {
      return get(`/api/music/tracks/${encodeURIComponent(id)}/progress-clock`, signal);
    },
    claimProgressSession(id, previousSessionId, signal) {
      return send(`/api/music/tracks/${encodeURIComponent(id)}/progress-session`, "POST", previousSessionId ? { previousSessionId } : {}, signal);
    },
    getPlaylists(signal) {
      return get("/api/music/playlists", signal);
    },
    getSmartPlaylists(signal) {
      return get("/api/music/smart-playlists", signal);
    },
    suggest(query, signal) {
      return get(`/api/music/suggest?q=${encodeURIComponent(query)}`, signal);
    },
    setFavorite(id, favorite, signal) {
      return send(`/api/music/tracks/${encodeURIComponent(id)}/favorite`, "POST", { favorite: Boolean(favorite) }, signal);
    },
    setRating(id, rating, signal) {
      return send(`/api/music/tracks/${encodeURIComponent(id)}/rating`, "POST", { rating }, signal);
    },
    setProgress(id, body, signal) {
      return send(`/api/music/tracks/${encodeURIComponent(id)}/progress`, "POST", body, signal);
    },
    setProgressKeepalive(id, body) {
      return api(`/api/music/tracks/${encodeURIComponent(id)}/progress`, { method: "POST", body, keepalive: true });
    },
    createPlaylist(body, signal) {
      return send("/api/music/playlists", "POST", { ...body, idempotencyKey: body.idempotencyKey || newPlaylistCreationKey() }, signal);
    },
    getPlaylistCreationReceipt(key, signal) {
      return get(`/api/music/playlists/creation-receipts/${encodeURIComponent(key)}`, signal, { cache: "no-store" });
    },
    addTrackToPlaylist(id, body, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}/tracks?return=receipt`, "POST", body, signal);
    },
    addTracksToPlaylist(id, trackIds, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}/tracks?return=receipt`, "POST", { trackIds }, signal);
    },
    reorderPlaylist(id, body, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}/tracks/order?return=receipt`, "PUT", body, signal);
    },
    updatePlaylist(id, body, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}`, "PUT", body, signal);
    },
    deletePlaylist(id, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}`, "DELETE", undefined, signal);
    },
    removeTrackFromPlaylist(id, trackId, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}/tracks/${encodeURIComponent(trackId)}?return=receipt`, "DELETE", undefined, signal);
    },
    removeTracksFromPlaylist(id, trackIds, signal) {
      return send(`/api/music/playlists/${encodeURIComponent(id)}/tracks/remove`, "POST", { trackIds }, signal);
    },
    importM3u(body, signal) {
      return send("/api/music/playlists/import-m3u", "POST", body, signal);
    },
    clearHistory(signal) {
      return send("/api/music/history", "DELETE", undefined, signal);
    },
    runScript(body, signal) {
      return send("/api/admin/scripts/run", "POST", body, signal);
    }
  };
}
