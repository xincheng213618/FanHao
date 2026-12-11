function mergePlaylistRows(byId, playlists) {
  for (const playlist of playlists) {
    const existing = byId.get(playlist.id);
    if (!existing || (playlist.updatedAt || "") > (existing.updatedAt || "")) byId.set(playlist.id, playlist);
  }
}

function sortPlaylistRows(byId) {
  return [...byId.values()].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
    || String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export function createMusicCatalogueRequests({
  fetchJson,
  getActiveUrl,
  isActive,
  state,
  selectedSmartPlaylist,
  selectedPlaylist,
  refreshMusicCatalogueUi
}) {
  const generations = { smart: 0, playlists: 0 };
  let playlistRead = null;

  async function load(kind, renderGuard) {
    if (!isActive() || (renderGuard && !renderGuard())) return;
    const generation = ++generations[kind];
    const activeUrl = getActiveUrl();
    const isCurrent = () => isActive()
      && generations[kind] === generation
      && getActiveUrl() === activeUrl
      && (!renderGuard || renderGuard());
    const currentPlaylistRead = kind === "playlists" ? { isCurrent, receipts: new Map() } : null;
    if (currentPlaylistRead) playlistRead = currentPlaylistRead;
    try {
      const data = await fetchJson(activeUrl, kind === "smart" ? "/api/music/smart-playlists" : "/api/music/playlists", {
        timeoutMs: 12000,
        signal: renderGuard?.signal
      });
      if (!isCurrent()) return;
      if (kind === "smart") {
        state.smartPlaylists = Array.isArray(data.smartPlaylists) ? data.smartPlaylists : [];
        state.summary = data.summary || state.summary;
        state.smartPlaylist = selectedSmartPlaylist();
      } else {
        const playlists = Array.isArray(data.playlists) ? data.playlists : [];
        if (currentPlaylistRead.receipts.size) {
          const byId = new Map(playlists.map(playlist => [playlist.id, playlist]));
          mergePlaylistRows(byId, currentPlaylistRead.receipts.values());
          state.playlists = sortPlaylistRows(byId);
        } else {
          state.playlists = playlists;
        }
        state.playlist = selectedPlaylist();
      }
    } catch {
      if (!isCurrent()) return;
      if (kind === "smart") {
        state.smartPlaylists = [];
        state.smartPlaylist = null;
      } else {
        if (currentPlaylistRead.receipts.size) return;
        state.playlists = [];
        state.playlist = null;
      }
    } finally {
      if (playlistRead === currentPlaylistRead) playlistRead = null;
    }
    refreshMusicCatalogueUi(kind, currentPlaylistRead?.receipts.size ? { keepShell: true } : undefined);
  }

  function publishPlaylistReceipts(playlists) {
    const byId = new Map((state.playlists || []).map(playlist => [playlist.id, playlist]));
    mergePlaylistRows(byId, playlists);
    const restored = playlists.map(playlist => byId.get(playlist.id));
    // A started list request may have missed a recovered playlist. Preserve
    // that receipt when it settles, while accepting the rest of its catalogue.
    if (playlistRead?.isCurrent()) mergePlaylistRows(playlistRead.receipts, restored);
    state.playlists = sortPlaylistRows(byId);
    state.playlist = selectedPlaylist();
    refreshMusicCatalogueUi("playlists", { keepShell: true });
    return restored;
  }

  return {
    loadSmartPlaylists: (renderGuard = null) => load("smart", renderGuard),
    loadPlaylists: (renderGuard = null) => load("playlists", renderGuard),
    publishPlaylistReceipts
  };
}
