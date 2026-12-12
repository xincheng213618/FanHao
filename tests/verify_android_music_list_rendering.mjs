import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Actual Android music modules and DOM in private Chromium. Synthetic metadata,
// controlled Audio, a random loopback port; no library, media or production service.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const www = path.join(root, "android-client", "www");
const legacyRevision = "1f6ddf213f0fbab4d417fdf61636b957d1909338";
const legacy = process.argv.includes("--legacy") || process.argv.includes("--measure-legacy");
const measureOnly = process.argv.includes("--measure-legacy");
const legacyQueueOrder = process.argv.includes("--legacy-queue-order");
const measureQueueOrder = process.argv.includes("--measure-queue-order");
const legacyQueueRemoval = process.argv.includes("--legacy-queue-removal");
const legacyQueueRemovalTail = process.argv.includes("--legacy-queue-removal-tail");
const measureQueueRemoval = process.argv.includes("--measure-queue-removal");
const measureQueueSearchPaging = process.argv.includes("--measure-queue-search-paging");
const queueSearchPagingOnly = measureQueueSearchPaging || process.argv.includes("--queue-search-paging-only");
const queueOrderOnly = process.argv.includes("--queue-order") || legacyQueueOrder || measureQueueOrder || legacyQueueRemoval || legacyQueueRemovalTail || measureQueueRemoval || queueSearchPagingOnly;
const batchQueueOnly = process.argv.includes("--batch-queue-only");
const queuePaginationOnly = process.argv.includes("--queue-pagination-only");
const playlistRecoveryOnly = process.argv.includes("--playlist-recovery-only");
const catalogueRevisionOnly = process.argv.includes("--catalogue-revision-only");
const searchDedupPaginationOnly = process.argv.includes("--search-dedup-pagination-only");
const searchPaginationStatusOnly = process.argv.includes("--search-pagination-status-only");
const versionFactsOnly = process.argv.includes("--version-facts-only");
const versionChoiceStrategyOnly = process.argv.includes("--version-choice-strategy-only");
const legacyContainment = process.argv.includes("--legacy-containment");
const legacyCoverOrder = process.argv.includes("--legacy-cover-order");
const legacyAuxiliary = process.argv.includes("--legacy-auxiliary");
const measureStartupPlayback = process.argv.includes("--measure-startup-playback");
const startupCatalogueOnly = process.argv.includes("--startup-catalogue-only");
const playbackTicksOnly = process.argv.includes("--playback-ticks-only");
const resumeReceiptOnly = process.argv.includes("--resume-receipt-only");
const legacySearchOverview = process.argv.includes("--legacy-search-overview");
const legacySearchOverviewServer = process.argv.includes("--legacy-search-overview-server");
const searchOverviewOnly = process.argv.includes("--search-overview-only") || legacySearchOverview || legacySearchOverviewServer;
const legacyComposition = process.argv.includes("--legacy-search-composition");
const compositionOnly = process.argv.includes("--composition-only") || legacyComposition;
const collectionSearchOnly = process.argv.includes("--collection-search-only");
const legacyRowLayout = process.argv.includes("--legacy-row-layout");
const legacyRowKeyboard = process.argv.includes("--legacy-row-keyboard");
const rowLayoutOnly = process.argv.includes("--row-layout-only") || legacyRowLayout || legacyRowKeyboard;
const rowNegativeCase = legacyRowLayout ? "row layout: flat titles and touch actions fit narrow viewports"
  : legacyRowKeyboard ? "row layout: real row and child keyboard/mouse activation stay distinct" : "";
const legacyTrackWriteLane = process.argv.includes("--legacy-track-write-lane");
const legacyTrackWriteRead = process.argv.includes("--legacy-track-write-read");
const trackWritesOnly = process.argv.includes("--track-writes-only") || legacyTrackWriteLane || legacyTrackWriteRead;
const trackWriteNegativeCase = legacyTrackWriteLane ? "track writes: rating lane sends one inflight and only the latest desired intent"
  : legacyTrackWriteRead ? "track writes: late real list and playback hydration GETs preserve confirmed fields" : "";
const legacyPlaybackFocus = process.argv.includes("--legacy-playback-focus");
const legacyPlaybackGrid = process.argv.includes("--legacy-playback-grid");
const playbackSettingsOnly = process.argv.includes("--playback-settings-only") || legacyPlaybackFocus || legacyPlaybackGrid;
const legacyMiniKeyboard = process.argv.includes("--legacy-mini-keyboard");
const legacyMiniGesture = process.argv.includes("--legacy-mini-gesture");
const miniPlayerOnly = process.argv.includes("--mini-player-only") || legacyMiniKeyboard || legacyMiniGesture;
let trackPreferencesSource = fs.readFileSync(path.join(www, "modules/music/music-track-preferences.js"), "utf8");
if (legacyTrackWriteLane || legacyTrackWriteRead) {
  const marker = legacyTrackWriteLane ? "      if (lane.active) {" : "      if (read && (saved.clock > read.clock";
  assert.equal(trackPreferencesSource.split(marker).length, 2, "write negative control must change one actual production hook");
  trackPreferencesSource = trackPreferencesSource.replace(marker, legacyTrackWriteLane ? "      if (false) {" : "      if (false && (saved.clock > read.clock");
}
const legacyControlFocus = process.argv.includes("--legacy-control-focus");
const unguardedControlIntent = process.argv.includes("--unguarded-control-intent");
const asyncFocusOnly = process.argv.includes("--async-focus-only") || legacyControlFocus || unguardedControlIntent;
const focusNegativeCase = legacyControlFocus ? "async control sort: success focuses the replacement trigger"
  : unguardedControlIntent ? "async control user tab then body: a pending reply cannot reclaim focus" : "";
let controlFocusSource = fs.readFileSync(path.join(www, "modules/music/music-control-focus.js"), "utf8");
if (legacyControlFocus || unguardedControlIntent) {
  const marker = legacyControlFocus ? "      target.focus({ preventScroll: true });"
    : '    for (const type of ["pointerdown", "keydown", "input", "compositionstart", "focusin", "wheel"]) listen(document, type);';
  assert.equal(controlFocusSource.split(marker).length, 2, "focus negative control must change one actual production hook");
  controlFocusSource = controlFocusSource.replace(marker, legacyControlFocus ? "      /* automatic control focus omitted */" : "    /* user interaction retirement omitted */");
}
const containmentRule = /\/\* Flat rows: 65px content[^]*?\n}\r?\n/;
const stylesSource = fs.readFileSync(path.join(www, "styles.css"), "utf8");
assert.match(stylesSource, containmentRule, "the full Android entry must include the flat-row rule");
const baselineStyles = stylesSource.replace(containmentRule, "");
const flatRows = ".music-mobile-shell > .music-mobile-list > .music-mobile-track";
const median = values => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
const executablePath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean).find(value => fs.existsSync(value));
assert(executablePath, "Chrome or Edge required for the private Android music fixture");
// Captured preceding local-removal algorithm, including its tail validation and
// explicit data-track-index/text renumbering. Never used by the production owner.
const legacyQueueRemovalTailKernel = function removeMountedQueueTrack(previousQueue, index) {
    const mounted = mountedQueueList, queue = state.queue;
    // Without a selected song the player previews queue[0]. A changed preview
    // needs the existing full render to rebind its track-specific actions.
    if (!mounted?.isCurrent() || mounted.queue !== previousQueue || (!state.current && index === 0)
      || queue.length !== previousQueue.length - 1 || mounted.list.children.length !== previousQueue.length) return false;
    for (let position = index; position < previousQueue.length; position++) {
      const row = mounted.list.children[position];
      if (!row?.classList.contains("music-mobile-queue-item") || row.dataset.trackId !== String(previousQueue[position]?.id || "")
        || Number(row.dataset.trackIndex) !== position || (position > index && queue[position - 1] !== previousQueue[position])) return false;
    }
    const removed = mounted.list.children[index], focused = document.activeElement;
    const restoreFocus = removed.contains(focused);
    const action = focused?.classList.contains("music-mobile-queue-action") ? focused.getAttribute("aria-label") : "";
    const top = mounted.list.scrollTop;
    removed.remove();
    mounted.queue = queue;
    if (!queue.length) mounted.list.append(messageBox("队列里还没有歌曲"));
    for (let position = index; position < queue.length; position++) {
      const row = mounted.list.children[position], number = row.querySelector(".music-mobile-queue-index");
      row.dataset.trackIndex = String(position);
      if (number && !number.querySelector(".music-mobile-playing-bars")) number.textContent = String(position + 1).padStart(2, "0");
    }
    for (const row of new Set(queue.length ? [mounted.list.children[0], mounted.list.children[queue.length - 1]] : [])) {
      if (!row) continue;
      const position = Number(row.dataset.trackIndex);
      for (const [label, disabled] of [["上移", position === 0], ["下移", position === queue.length - 1]]) {
        const button = row.querySelector(`[aria-label="${label}"]`);
        if (button) { button.disabled = disabled; button.classList.toggle("disabled", disabled); }
      }
    }
    mounted.count.textContent = `${formatNumber(queue.length)} 首`;
    mounted.save.disabled = !queue.length;
    mounted.manage.disabled = queue.length <= 1;
    mounted.clear.disabled = queueRemovableCount() <= 0;
    const toggle = els.viewContent?.querySelector(".music-mobile-full-queue");
    if (toggle) toggle.disabled = !queue.length;
    if (restoreFocus) {
      const row = mounted.list.children[Math.min(index, queue.length - 1)];
      const requested = action ? row?.querySelector(`[aria-label="${action}"]`) : null;
      const fallback = action ? [...(row?.querySelectorAll(".music-mobile-queue-action") || [])].find(button => !button.disabled) : null;
      (requested && !requested.disabled ? requested : fallback || row || mounted.close).focus({ preventScroll: true });
    }
    mounted.list.scrollTop = top;
    return true;
  }.toString();
let viewsSource = fs.readFileSync(path.join(www, "modules/music/music-views.js"), "utf8");
const versionInfoHook = "export function getTrackVersionInfo(track = {}) {";
const versionGroupHook = "function materializeTrackVersionGroup(first, versions) {";
const versionModuleSource = fs.readFileSync(path.join(www, "modules/music/track-versions.js"), "utf8");
assert.equal(versionModuleSource.split(versionInfoHook).length, 2, "instrument one actual version-info function");
assert.equal(versionModuleSource.split(versionGroupHook).length, 2, "instrument one actual version-group materializer");
const versionSource = versionModuleSource.replace(versionInfoHook, versionInfoHook + `
  if (typeof globalThis.__versionGroupReads === "number"
    && new Error().stack?.split("\\n")[2]?.includes("/modules/music/track-versions.js")) globalThis.__versionGroupReads++;`)
  .replace(versionGroupHook, versionGroupHook + `
  if (typeof globalThis.__versionGroupsBuilt === "number") globalThis.__versionGroupsBuilt++;`);
if (legacyQueueOrder) {
  const hook = "  function replaceMountedQueueOrder(previousQueue, move = null) {";
  assert.equal(viewsSource.split(hook).length, 2, "queue negative control restores the actual whole-shell fallback at one production hook");
  viewsSource = viewsSource.replace(hook, hook + "\n    return false; // Restore the preceding whole-shell queue rendering path.");
}
if (legacyQueueRemoval) {
  const hook = "  function removeMountedQueueTrack(previousQueue, index) {";
  assert.equal(viewsSource.split(hook).length, 2, "removal negative control restores one actual whole-shell fallback");
  viewsSource = viewsSource.replace(hook, hook + "\n    return false; // Restore the preceding whole-shell queue removal path.");
}
if (legacyQueueRemovalTail) {
  const start = viewsSource.indexOf("  function removeMountedQueueTrack(previousQueue, index) {"),
    end = viewsSource.indexOf("  function clearQueueExceptCurrent()", start);
  assert(start >= 0 && end > start, "restore one complete preceding local-removal kernel");
  viewsSource = viewsSource.slice(0, start) + "  " + legacyQueueRemovalTailKernel + "\n\n" + viewsSource.slice(end);
}
if (legacyMiniKeyboard) {
  const hook = /(    const open = document\.createElement\()"button"(\);\r?\n    open\.type = "button";\r?\n    open\.className = "music-mobile-mini-open";)/g;
  assert.equal([...viewsSource.matchAll(hook)].length, 1, "mini keyboard negative restores one actual non-native opener");
  viewsSource = viewsSource.replace(hook, '$1"span"$2');
}
if (legacyMiniGesture) {
  const marker = "      if (!start || !isCurrent() || open.disabled) return;";
  assert.equal(viewsSource.split(marker).length, 2, "mini gesture negative changes one actual end-of-gesture ownership guard");
  viewsSource = viewsSource.replace(marker, "      if (!start || open.disabled) return;");
}
if (legacyPlaybackFocus) {
  const marker = '      "playback-close": ".music-mobile-playback-settings-sheet .music-mobile-playback-settings-close",';
  assert.equal(viewsSource.split(marker).length, 2, "playback focus negative must change one actual target mapping");
  viewsSource = viewsSource.replace(marker, '      "playback-close": ".fixture-missing-playback-focus",');
}
let rowHomeCss = fs.readFileSync(path.join(www, "modules/music/home.css"), "utf8");
if (legacyPlaybackGrid) {
  const blocks = [...rowHomeCss.matchAll(/body\.music-mobile-view \.music-mobile-playback-settings-body\s*\{[^}]+\}/g)]
    .filter(match => match[0].includes("grid-auto-rows: max-content;"));
  assert.equal(blocks.length, 1, "playback grid negative must restore one actual pre-fix row sizing rule");
  rowHomeCss = rowHomeCss.replace(blocks[0][0], blocks[0][0].replace(/^\s*grid-auto-rows: max-content;\r?\n/m, ""));
}
if (legacyRowLayout) {
  const rule = /body\.music-mobile-view \.music-mobile-track \.music-mobile-icon-button\.track-label\s*\{[^}]+\}/g;
  assert.equal([...rowHomeCss.matchAll(rule)].length, 1, "restore the actual historical 34px row actions in one production rule");
  rowHomeCss = rowHomeCss.replace(rule, block => block.replaceAll("44px", "34px"));
}
if (legacyRowKeyboard) {
  const marker = "      if (event.target !== row) return;";
  assert.equal(viewsSource.split(marker).length, 2, "restore the actual old row keyboard handler without its descendant guard");
  viewsSource = viewsSource.replace(marker, "      /* old row keyboard handler accepted descendant keys */");
}
if (legacyComposition) {
  const guard = "const isComposing = (event) => composing || event?.isComposing || event?.keyCode === 229;";
  assert.equal(viewsSource.split(guard).length, 2);
  viewsSource = viewsSource.replace(guard, "const isComposing = () => false;");
}
let paginationSource = fs.readFileSync(path.join(www, "modules/music/music-list-pagination.js"), "utf8");
if (legacyCoverOrder) {
  const currentOrder = /    img.alt = ([^\n]*)\r?\n    img.loading = ([^\n]*)\r?\n    img.decoding = "async";\r?\n    img.src = coverSource\(item\);/;
  assert.match(viewsSource, currentOrder, "negative control must restore the actual previous renderCover order");
  viewsSource = viewsSource.replace(currentOrder, "    img.src = coverSource(item);\n    img.alt = $1\n    img.loading = $2\n    img.decoding = \"async\";");
}
if (legacy) {
  // This exact old pagination kernel still uses render() for both phases. Current
  // page callbacks are ignored, so the real old whole-shell path is exercised.
  const result = spawnSync("git", ["show", `${legacyRevision}:android-client/www/modules/music/music-list-pagination.js`], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  paginationSource = result.stdout;
  assert.match(paginationSource, /state\.loadingMore = true;\s+render\(\);/);
  // Retain the previous actual per-tick row scan for the diagnostic comparison.
  viewsSource = viewsSource.replace(/    const rowsKey = JSON\.stringify\(\[playbackRowsGeneration, currentId, playing\]\);\s+if \(rowsKey === playbackRowsKey\) return;\s+playbackRowsKey = rowsKey;\r?\n/, "");
  const targetReads = "querySelectorAll(targetRows)";
  assert.equal(viewsSource.split(targetReads).length, 2);
  viewsSource = viewsSource.replace(targetReads, "querySelectorAll(trackRows)");
}
assert.match(viewsSource, /  installLifecycle\(\);/);
if (legacyAuxiliary) {
  // Restore only the previous successful side-response refresh, preserving the
  // current request ownership. The negative must fail on DOM replacement.
  const callback = "refreshMusicCatalogueUi: (kind) => refreshMusicCatalogueUi(kind)";
  assert.equal(viewsSource.split(callback).length, 2, "negative must replace the actual side-request refresh callback exactly once");
  viewsSource = viewsSource.replace(callback, "refreshMusicCatalogueUi: () => renderMusicUiPreservingSearch()");
}
if (legacySearchOverview || legacySearchOverviewServer) {
  const guard = "    if (signal?.aborted || getActiveUrl() !== requestUrl || (renderGuard && !renderGuard())) return;";
  assert.equal(viewsSource.split(guard).length, 2, "negative must replace the actual overview continuation guard exactly once");
  viewsSource = viewsSource.replace(guard, legacySearchOverviewServer
    ? "    if (signal?.aborted || (renderGuard && !renderGuard())) return;"
    : "    if (renderGuard && !renderGuard()) return;");
}
viewsSource = viewsSource.replace("  function renderShell() {", `
  function renderShell() {
    const started = performance.now(), before = window.__created;
    try { return renderShellMeasured(); }
    finally { window.__shellCalls.push({ ms: performance.now() - started, created: window.__created - before, rows: els.viewContent.querySelectorAll('.music-mobile-list .music-mobile-track').length }); }
  }
  function renderShellMeasured() {`);
viewsSource = viewsSource.replace("  installLifecycle();", `
  window.__musicListFixture = {
    state, audio: () => audio, open: id => openTrack(id), search: query => refreshMountedSearchResults(query),
    playbackSource: () => currentPlaybackUrl, hydrate: id => hydratePromotedTrack(id),
    seed: (data, options = {}) => {
      // Synthetic read DTOs still pass the production provenance boundary. The
      // preference regressions below establish owners through real GET/open.
      const fixtureOwner = trackPreferences.owner(getActiveUrl(), captureAccountOwner(getActiveUrl()));
      trackPreferences.preparePayload(data, fixtureOwner);
      if (options.queue) trackPreferences.preparePayload({ tracks: options.queue }, fixtureOwner);
      if (options.current) trackPreferences.preparePayload({ track: options.current }, fixtureOwner);
      state.data = ["artists", "albums"].includes(options.mode || state.mode)
        ? data : { ...data, rawTracks: data.tracks, rawLoaded: data.tracks.length };
      state.summary = data.summary; state.queue = data.tracks; state.hasMore = data.hasMore;
      Object.assign(state, options);
      if (options.mode === "playlist" && options.playlistId === data.playlist?.id) {
        applyLoadedMusicData(data);
        if (options.queue) replaceListQueue(options.queue);
      }
      renderShell();
    },
    more: () => loadMoreTracks(), render: () => renderShell(), locate: () => locateCurrentTrack(), deactivate: () => deactivate(),
    side: kind => kind === 'smart' ? loadSmartPlaylists() : loadPlaylists(),
    route: params => renderMusicList(params)
  };
  installLifecycle();`);
if (queueOrderOnly) {
  const hook = /^  async function persistPlaylistQueueOrder\(([^)]*)\) \{/m;
  assert.match(viewsSource, hook);
  viewsSource = viewsSource.replace(hook, `  function persistPlaylistQueueOrder(...args) {
    const task = persistPlaylistQueueOrderObserved(...args);
    (window.__queueOrderTasks ||= []).push(task.then(() => null, error => error?.message));
    return task;
  }
  async function persistPlaylistQueueOrderObserved($1) {`);
}
viewsSource = viewsSource.replace("render: renderMusicUiPreservingSearch,", "render: () => { const start = performance.now(); renderMusicUiPreservingSearch(); window.__renderSamples.push(performance.now() - start); },");
// Observe the real quick-filter task without replacing its request/render logic.
const mountedSearchHook = /^  async function refreshMountedSearchResults\(([^)]*)\) \{/m;
assert.match(viewsSource, mountedSearchHook);
viewsSource = viewsSource.replace(mountedSearchHook, `  function refreshMountedSearchResults(...args) {
    const task = refreshMountedSearchResultsMeasured(...args);
    if (window.__captureFocusRequests) window.__fixtureFilterTask = task;
    return task;
  }
  async function refreshMountedSearchResultsMeasured($1) {`);
// Observe promises from the real UI handlers; keep their requests and ownership
// decisions intact, including replies which intentionally produce no DOM work.
for (const name of ["toggleFavorite", "setTrackRating"]) {
  const hook = new RegExp(`^  (?:async )?function ${name}\\(([^)]*)\\) \\{`, "m");
  assert.match(viewsSource, hook);
  viewsSource = viewsSource.replace(hook, `  function ${name}(...args) {
    const task = Promise.resolve(${name}Measured(...args));
    if (window.__captureTrackWrites) window.__trackWriteTasks.push(task.then(() => null, error => ({ code: error?.code, message: error?.message })));
    return task;
  }
  async function ${name}Measured($1) {`);
}
// The legacy baseline page had the same callback shape with no comma additions.
if (!viewsSource.includes("window.__renderSamples.push")) viewsSource = viewsSource.replace("render: renderMusicUiPreservingSearch", "render: () => { const start = performance.now(); renderMusicUiPreservingSearch(); window.__renderSamples.push(performance.now() - start); }");
viewsSource = viewsSource.replace("setLoadingState: setMusicPaginationLoadingState,", "setLoadingState: loading => { const start = performance.now(), value = setMusicPaginationLoadingState(loading); window.__phaseSamples.push({ phase: 'loading', ms: performance.now() - start }); return value; },")
  .replace("appendPage: appendMusicTrackPage", "appendPage: payload => { const start = performance.now(), value = appendMusicTrackPage(payload); window.__phaseSamples.push({ phase: 'append', ms: performance.now() - start }); return value; }");

const track = (index, overrides = {}) => ({ id: `T${index}`, title: `Synthetic Track ${index}`, artist: "Synthetic Artist", artistId: "S", album: "Synthetic Album", albumId: "A", durationMs: 180000, streamUrl: `/synthetic/audio/${index}`, coverUrl: `/synthetic/cover/${index}.svg`, fileName: `T${index}.mp3`, ...overrides });
const summary = { totals: { tracks: 2000, artists: 1, albums: 1, durationMs: 360000000 }, roots: [], recent: [], topPlayed: [] };
const data = (count, offset = 0, extra = {}) => ({ tracks: Array.from({ length: count }, (_, index) => track(offset + index + 1)), total: 2000, hasMore: true, summary, artists: [], albums: [], genres: [], languages: [], ...extra });
const auxiliarySmart = { smartPlaylists: [{ id: "S-late", name: "Late Smart", description: "Side description", trackCount: 80 }] };
const auxiliaryPlaylists = { playlists: [{ id: "P-late", name: "Late Playlist", description: "Side description", trackCount: 80 }] };
const gates = new Set(), errors = [], unexpected = [], requests = [];
let trackWriteFixture = null;
let browser, checks = 0;
const requestHandler = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin || "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-FanHao-Client, X-FanHao-Account-Owner");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  const url = new URL(req.url, `http://${req.headers.host}`);
  requests.push(`${url.pathname}${url.search}`);
  try {
    if (trackWriteFixture && await trackWriteFixture.handle(req, res, url)) return;
    const gate = [...gates].find(item => !item.used && item.match(url, req.method));
    if (gate) {
      gate.used = true; gate.url = `${url.pathname}${url.search}`; gate.method = req.method;
      if (req.method === "PUT" && url.pathname.endsWith("/tracks/order")
        || req.method === "POST" && (url.pathname === "/api/music/playlists"
          || /^\/api\/music\/playlists\/[^/]+\/tracks$/.test(url.pathname))) {
        const chunks = []; for await (const chunk of req) chunks.push(chunk);
        gate.input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      }
      gate.requestedResolve();
      res.once("close", () => { gate.closed = true; });
      await gate.promise;
      if (gate.error) { json(res, { error: gate.error }, 503); return; }
      if (gate.body) { json(res, gate.body); return; }
    }
    if (url.pathname === "/probe") { res.writeHead(200, { "Content-Type": "text/html" }); res.end(harness(url)); return; }
    if (url.pathname === "/api/music/tracks") { json(res, data(80, Number(url.searchParams.get("offset") || 0))); return; }
    if (url.pathname === "/api/music/suggest") { json(res, { tracks: [], artists: [], albums: [] }); return; }
    if (url.pathname === "/api/music/smart-playlists") { json(res, { smartPlaylists: [] }); return; }
    if (url.pathname === "/api/music/playlists") { json(res, { playlists: [] }); return; }
    if (/^\/api\/music\/(?:smart-playlists|playlists)\/[^/]+$/.test(url.pathname)) { json(res, data(80)); return; }
    if (url.pathname === "/api/music/artists") { json(res, { artists: [], total: 0, summary }); return; }
    if (url.pathname === "/api/music/albums") { json(res, { albums: [], total: 0, summary }); return; }
    if (url.pathname === "/api/music/search-lyrics") { json(res, { matches: [], total: 0 }); return; }
    if (url.pathname === "/api/music/lyrics/search") { json(res, { query: url.searchParams.get("q") || "", matches: [], total: 0,
      limit: Number(url.searchParams.get("limit") || 4), offset: Number(url.searchParams.get("offset") || 0), hasMore: false }); return; }
    if (/^\/api\/music\/tracks\/T\d+$/.test(url.pathname) && req.method === "GET") { json(res, { track: track(Number(url.pathname.split("T").at(-1))), lyrics: [] }); return; }
    if (url.pathname.startsWith("/api/music/tracks/") && req.method === "POST") { for await (const _chunk of req) { /* only synthetic progress traffic */ } json(res, { ok: true }); return; }
    if (url.pathname.startsWith("/api/")) { unexpected.push(url.pathname); json(res, { error: "unmodelled fixture API" }, 404); return; }
    if (url.pathname.startsWith("/synthetic/audio/")) {
      // Actual Android playback fetches its protected source into a blob before
      // assigning Audio.src. Supply generated bytes; AudioDouble never decodes them.
      res.writeHead(200, { "Content-Type": "audio/mpeg" }); res.end(Buffer.from("private controlled audio double")); return;
    }
    if (url.pathname.startsWith("/synthetic/") || url.pathname.startsWith("/assets/")) { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#888"/></svg>'); return; }
    if (url.pathname === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    const target = path.resolve(www, url.pathname.replace(/^\/+/, ""));
    assert(target.startsWith(`${www}${path.sep}`), "static fixture path outside Android www");
    const source = url.pathname === "/modules/music/music-views.js" ? viewsSource : url.pathname === "/modules/music/music-list-pagination.js" ? paginationSource : url.pathname === "/modules/music/music-control-focus.js" ? controlFocusSource : url.pathname === "/modules/music/music-track-preferences.js" ? trackPreferencesSource : url.pathname === "/modules/music/track-versions.js" ? versionSource : url.pathname === "/modules/music/home.css" ? rowHomeCss : url.pathname === "/styles.css" ? (legacyContainment ? baselineStyles : stylesSource) : await fs.promises.readFile(target);
    res.writeHead(200, { "Content-Type": target.endsWith(".js") ? "text/javascript" : target.endsWith(".css") ? "text/css" : "application/octet-stream" }); res.end(source);
  } catch (error) { unexpected.push(`${url.pathname}: ${error.message}`); if (!res.destroyed) json(res, { error: error.message }, 500); }
};
const server = createServer(requestHandler), alternateServer = createServer(requestHandler);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
await new Promise(resolve => alternateServer.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const alternateBase = `http://127.0.0.1:${alternateServer.address().port}`;
const run = async (name, task) => {
  if (batchQueueOnly && !name.startsWith("batch queue:")) return;
  if (playlistRecoveryOnly && !name.startsWith("playlist recovery:")) return;
  if (queueOrderOnly && !name.startsWith("queue order:")) return;
  if (miniPlayerOnly && !name.startsWith("mini player:")) return;
  if (legacyMiniKeyboard && name !== "mini player: native mouse Enter and Space roundtrips retain deep scroll and focus") return;
  if (legacyMiniGesture && name !== "mini player: retired mini and fullscreen nodes cannot change the new surface") return;
  if (playbackSettingsOnly && !name.startsWith("playback settings:")) return;
  if (legacyPlaybackFocus && name !== "playback settings: real Tab cycle and Escape keep focus in the active dialog") return;
  if (legacyPlaybackGrid && name !== "playback settings: cover and lyrics entry and scrollable controls fit three mobile viewports") return;
  if (trackWritesOnly && !name.startsWith("track writes:")) return;
  if (trackWriteNegativeCase && name !== trackWriteNegativeCase) return;
  if (compositionOnly && !name.startsWith("composition:")) return;
  if (asyncFocusOnly && !name.startsWith("async control ")) return;
  if (focusNegativeCase && name !== focusNegativeCase) return;
  if (rowLayoutOnly && !name.startsWith("row layout:")) return;
  if (rowNegativeCase && name !== rowNegativeCase) return;
  await task(); checks++; console.log(`${measureOnly || measureQueueOrder || measureQueueRemoval ? "MEASURE" : "PASS"} ${name}`);
};
try {
  browser = await chromium.launch({ executablePath, headless: true });
  if (playbackTicksOnly) {
    await verifyPlaybackTickControls();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music playback ticks: ${checks} actual Chromium scenarios`);
  } else if (versionFactsOnly) {
    await verifySearchVersionFacts();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music search version facts: ${checks} actual Chromium scenarios`);
  } else if (versionChoiceStrategyOnly) {
    await verifySearchVersionChoiceStrategy();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music search version choice strategy: ${checks} actual Chromium scenarios`);
  } else if (searchDedupPaginationOnly) {
    await verifySearchDedupPagination();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music search dedup pagination: ${checks} actual Chromium scenarios`);
  } else if (searchPaginationStatusOnly) {
    await verifySearchPaginationStatus();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music search pagination status: ${checks} actual Chromium scenarios`);
  } else if (catalogueRevisionOnly) {
    await verifyCatalogueRevisionPagination();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music catalogue revision: ${checks} actual Chromium scenarios`);
  } else if (queueOrderOnly) {
    await verifyQueueOrderRendering();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`${measureQueueOrder || measureQueueRemoval ? "DIAGNOSTIC" : "PASS"} Android music queue rendering: ${checks} actual Chromium scenarios`);
  } else if (batchQueueOnly) {
    await verifyMusicBatchQueue();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music batch queue: ${checks} actual Chromium scenarios`);
  } else if (queuePaginationOnly) {
    await verifyMusicQueuePagination();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music queue pagination: ${checks} actual Chromium scenarios`);
  } else if (playlistRecoveryOnly) {
    await verifyPlaylistCreationRecovery();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music playlist recovery: ${checks} actual Chromium scenarios`);
  } else if (collectionSearchOnly) {
    await verifyCollectionSearch();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  } else if (startupCatalogueOnly || measureStartupPlayback) {
    await verifyStartupPlayback();
    if (!measureStartupPlayback) await verifyStartupCatalogue();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  } else if (resumeReceiptOnly) {
    await verifyRejectedProgressResume();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
  } else {
  if (!measureOnly && !searchOverviewOnly) await verifyMusicSearchComposition();
  if (!measureOnly && !searchOverviewOnly) await verifyRejectedProgressResume();
  if (searchOverviewOnly) {
    await verifySearchOverviewOwnership();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music search overview: ${checks} actual Chromium scenarios`);
  }
  for (const count of searchOverviewOnly ? [] : [300, 1000]) await run(`flat library ${count}: loading and append preserve rows/player`, async () => {
    const page = await newPage(), gate = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === String(count), data(80, count));
    try {
      await seed(page, count); await page.evaluate(async () => {
        const f = __musicListFixture;
        await f.open("T1");
        f.audio().currentTime = 41;
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => {
        const f = __musicListFixture;
        snapshot(); window.__loadStart = performance.now(); window.__loadTask = f.more(); window.__loadingSyncMs = performance.now() - __loadStart;
      });
      await requested(gate);
      await page.evaluate(() => { __row.dataset.fixtureObserved = "true"; });
      const loading = await page.evaluate(() => ({ ...identities(), created: __created, synchronousMs: __loadingSyncMs, buttonDisabled: document.querySelector(".music-mobile-load-more").disabled, audioTime: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused }));
      if (!measureOnly) {
        assert.equal(loading.rowConnected, true); assert.equal(loading.miniConnected, true); assert.equal(loading.observerStillMounted, true);
        assert(loading.observedChanges > 0, "the existing row observer must remain attached during loading");
        assert.equal(loading.created, 0, "loading must update its existing button without rebuilding elements"); assert.equal(loading.buttonDisabled, true); assert.equal(loading.audioTime, 41); assert.equal(loading.paused, false);
      }
      await page.evaluate(() => { __created = 0; window.__settleStart = performance.now(); });
      gate.release(); await page.evaluate(() => __loadTask);
      const success = await page.evaluate(() => ({ ...identities(), created: __created, elapsedMs: performance.now() - __settleStart, rows: document.querySelectorAll(".music-mobile-list .music-mobile-track").length, rawLoaded: __musicListFixture.state.data.rawLoaded, renderSamples: __renderSamples, phaseSamples: __phaseSamples, audioTime: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused }));
      if (!measureOnly) {
        assert.equal(success.rowConnected, true); assert.equal(success.miniConnected, true); assert.equal(success.observerStillMounted, true);
        assert.equal(success.rows, count + 80); assert.equal(success.rawLoaded, count + 80); assert(success.created < 1600, `80 rows should create O(80) elements, got ${success.created}`);
        assert.equal(success.audioTime, 41); assert.equal(success.paused, false); assert.equal(new URL(gate.url, base).searchParams.get("offset"), String(count));
      }
      const ticks = await measurePlaybackTicks(page);
      console.log(JSON.stringify({ mode: legacy ? "legacy" : "current", count, loading, success, ticks }));
      if (!measureOnly) {
        assert.deepEqual(ticks.currentRows, ["T1"]);
        assertPlaybackTickControls(ticks);
      }
    } finally { gate.release(); await page.close(); }
  });
  if (!measureOnly && !searchOverviewOnly) {
    await verifyCatalogueRevisionPagination();
    await verifySearchDedupPagination();
    await verifySearchPaginationStatus();
    await verifySearchVersionFacts();
    await verifySearchVersionChoiceStrategy();
    await run("failed page keeps rows and retries the same raw offset", async () => {
      const page = await newPage(); try {
        await seed(page, 300); const failed = hold(url => url.searchParams.get("offset") === "300", null, "controlled page error");
        await page.evaluate(() => { snapshot(); window.__loadTask = __musicListFixture.more().then(() => null, error => error.message); }); await requested(failed); failed.release();
        assert.equal(await page.evaluate(() => __loadTask), "controlled page error");
        assert.deepEqual(await page.evaluate(() => ({ row: __row.isConnected, mini: __mini.isConnected, disabled: document.querySelector(".music-mobile-load-more").disabled, count: __musicListFixture.state.data.rawLoaded })), { row: true, mini: true, disabled: false, count: 300 });
        const button = page.locator(".music-mobile-load-more");
        assert.equal(await button.textContent(), "加载失败，点击重试");
        const retry = hold(url => url.searchParams.get("offset") === "300", data(80, 300));
        await button.click(); await requested(retry);
        assert.equal(await button.textContent(), "正在加载…");
        retry.release(); await page.waitForFunction(() => !__musicListFixture.state.loadingMore);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 380);
        assert.match(await button.textContent(), /加载更多/);
      } finally { await page.close(); }
    });
    for (const [mode, rowKind] of [["artists", "artist"], ["albums", "album"]]) await run(`${mode} page failure keeps content and offers retry`, async () => {
      const page = await newPage();
      const item = index => ({ id: `${rowKind}-${index}`, name: `歌手 ${index}`, title: `专辑 ${index}`, trackCount: 5 });
      const matches = url => url.pathname === `/api/music/${mode}` && url.searchParams.get("offset") === "1";
      const failed = hold(matches, null, "controlled collection page error");
      const retry = hold(matches, { [mode]: [item(2)], total: 2, hasMore: false, summary });
      try {
        const body = { tracks: [], [mode]: [item(1)], total: 2, hasMore: true, summary };
        await page.evaluate(({ body, mode }) => __musicListFixture.seed(body, { mode }), { body, mode });
        const rows = page.locator(`.music-mobile-collection-${rowKind}-row`);
        const button = page.locator(".music-mobile-load-more");
        await button.click(); await requested(failed); failed.release();
        await button.filter({ hasText: "加载失败，点击重试" }).waitFor();
        assert.equal(await rows.count(), 1);
        await button.click(); await requested(retry); retry.release();
        await rows.nth(1).waitFor();
        assert.equal(await rows.count(), 2);
        assert.equal(await button.count(), 0);
      } finally { failed.release(); retry.release(); await page.close(); }
    });
    for (const [mode, rowKind] of [["artists", "artist"], ["albums", "album"]]) await run(`${mode} overlaps keep unique rows and advance the server offset`, async () => {
      const page = await newPage();
      const item = (id, label = `目录条目 ${id}`) => ({ id: `${rowKind}-${id}`, name: label, title: label, trackCount: 5 });
      const matches = offset => url => url.pathname === `/api/music/${mode}` && url.searchParams.get("offset") === String(offset);
      const overlap = hold(matches(2), { [mode]: [item(2, "更新后的条目"), item(3)], total: 6, hasMore: true, summary });
      const empty = hold(matches(4), { [mode]: [], total: 6, hasMore: true, summary });
      try {
        const body = { tracks: [], [mode]: [item(1), item(2)], total: 6, hasMore: true, summary };
        await page.evaluate(({ body, mode }) => __musicListFixture.seed(body, { mode }), { body, mode });
        const rows = page.locator(`.music-mobile-collection-${rowKind}-row`);
        const more = page.locator(".music-mobile-load-more");
        await more.click(); await requested(overlap); overlap.release();
        await rows.filter({ hasText: "更新后的条目" }).waitFor();
        assert.equal(await rows.count(), 3, "overlapping rows update by ID and do not create duplicates");
        assert.equal(await rows.filter({ hasText: "目录条目 2" }).count(), 0);
        await more.click(); await requested(empty); empty.release();
        await more.waitFor({ state: "detached" });
        assert.equal(await rows.count(), 3, "an empty continuation preserves rows and cannot request the same offset forever");
      } finally { overlap.release(); empty.release(); await page.close(); }
    });
    for (const ignoreAbort of [false, true]) for (const error of ["", "obsolete page error"]) await run(`route/filter supersedes ${ignoreAbort ? "ignored-abort" : "normal-abort"} page ${error ? "error" : "success"}`, async () => {
      const page = await newPage({ ignoreAbort }); const gate = hold(url => url.searchParams.get("offset") === "300", data(80, 300), error);
      try {
        await seed(page, 300); await page.evaluate(() => { window.__loadTask = __musicListFixture.more(); }); await requested(gate);
        await page.evaluate(() => __musicListFixture.route({ mode: "library", dashboard: "0", favorite: "1" }));
        const before = await page.locator(".music-mobile-list .music-mobile-track").count(); gate.release(); await page.evaluate(() => __loadTask);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), before); assert.equal(before, 80);
        assert.equal(await page.evaluate(() => __musicListFixture.state.loadingMore), false);
        assert.match(await page.locator(".music-mobile-load-more").textContent(), /加载更多/);
      } finally { gate.release(); await page.close(); }
    });
    await run("real load-more button double click starts only one page", async () => {
      const page = await newPage(), gate = hold(url => url.searchParams.get("offset") === "300", data(80, 300));
      try {
        await seed(page, 300); const before = requests.filter(key => new URL(key, base).searchParams.get("offset") === "300").length;
        await page.evaluate(() => { snapshot(); const more = document.querySelector(".music-mobile-load-more"); more.click(); more.click(); }); await requested(gate);
        gate.release(); await page.waitForFunction(() => !__musicListFixture.state.loadingMore);
        assert.equal(requests.filter(key => new URL(key, base).searchParams.get("offset") === "300").length - before, 1);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 380); assert.equal(await page.evaluate(() => __row.isConnected && __mini.isConnected), true);
      } finally { gate.release(); await page.close(); }
    });
    await run("empty final library has no pagination request", async () => {
      const page = await newPage(); try {
        await page.evaluate(body => __musicListFixture.seed(body), data(0, 0, { hasMore: false, total: 0 }));
        const countTrackReads = () => requests.filter(key => new URL(key, base).pathname === "/api/music/tracks").length;
        const before = countTrackReads(); await page.evaluate(() => __musicListFixture.more());
        assert.equal(countTrackReads(), before); assert.equal(await page.locator(".music-mobile-load-more").count(), 0); assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 0);
      } finally { await page.close(); }
    });
    await run("same-ID metadata refresh and new-ID append remain unique", async () => {
      const page = await newPage(); const body = data(1, 300, { tracks: [track(1, { title: "Updated row", favorite: true }), track(301)], hasMore: false }); const gate = hold(url => url.searchParams.get("offset") === "300", body);
      try {
        await seed(page, 300); await page.evaluate(() => { __musicListFixture.state.current = __musicListFixture.state.data.tracks[0]; __musicListFixture.audio().paused = false; __musicListFixture.render(); snapshot(); window.__loadTask = __musicListFixture.more(); });
        await requested(gate); gate.release(); await page.evaluate(() => __loadTask);
        assert.equal(await page.locator('.music-mobile-list .music-mobile-track[data-track-id="T1"]').count(), 1); assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 301);
        assert.match(await page.locator('.music-mobile-list [data-track-id="T1"]').innerText(), /Updated row/); assert.equal(await page.evaluate(() => __musicListFixture.state.data.rawLoaded), 302);
        assert.equal(await page.locator('.music-mobile-list [data-track-id="T1"][data-current="true"]').count(), 1); assert.equal(await page.evaluate(() => __mini.isConnected), true);
        await page.evaluate(() => { __musicListFixture.render(); });
        assert.equal(await page.locator('.music-mobile-list [data-track-id="T1"]').count(), 1); assert.match(await page.locator('.music-mobile-list [data-track-id="T1"]').innerText(), /Updated row/);
        assert.deepEqual(await page.evaluate(() => ({ visible: __musicListFixture.state.data.tracks.length, queue: __musicListFixture.state.queue.length, unique: new Set(__musicListFixture.state.queue.map(track => track.id)).size, title: __musicListFixture.state.queue[0].title })), { visible: 301, queue: 301, unique: 301, title: "Updated row" });
        const next = hold(url => url.searchParams.get("offset") === "302", data(1, 301, { hasMore: false }));
        await page.evaluate(() => { __musicListFixture.state.hasMore = true; __musicListFixture.render(); window.__loadTask = __musicListFixture.more(); }); await requested(next); next.release(); await page.evaluate(() => __loadTask);
        assert.equal(await page.evaluate(() => __musicListFixture.state.data.rawLoaded), 303); assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 302);
      } finally { gate.release(); await page.close(); }
    });
    for (const count of [0, 80]) await run(`final page ${count} appended rows removes load-more`, async () => {
      const page = await newPage(); const gate = hold(url => url.searchParams.get("offset") === "300", data(count, 300, { hasMore: false }));
      try { await seed(page, 300); await page.evaluate(() => { snapshot(); window.__loadTask = __musicListFixture.more(); }); await requested(gate); gate.release(); await page.evaluate(() => __loadTask);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 300 + count); assert.equal(await page.locator(".music-mobile-load-more").count(), 0); assert.equal(await page.evaluate(() => __row.isConnected && __mini.isConnected), true);
      } finally { gate.release(); await page.close(); }
    });
    await run("play/pause/current changes and newly mounted rows initialize playback marks", async () => {
      const page = await newPage(), gate = hold(url => url.searchParams.get("offset") === "300", data(80, 300));
      const row = id => page.locator(`.music-mobile-list .music-mobile-track[data-track-id="${id}"]`);
      try {
        await seed(page, 300);
        await row("T1").locator(".music-mobile-track-text").click();
        await row("T1").and(page.locator('.playing[data-current="true"]')).waitFor();
        await page.evaluate(() => __musicListFixture.audio().pause());
        assert.equal(await row("T1").and(page.locator('.active:not(.playing)[data-current="true"]')).count(), 1);

        await row("T2").locator(".music-mobile-track-text").click();
        await row("T2").and(page.locator('.playing[data-current="true"]')).waitFor();
        assert.equal(await row("T1").and(page.locator(".active")).count(), 0);
        await page.evaluate(() => __musicListFixture.render());
        assert.equal(await row("T2").and(page.locator('.playing[data-current="true"]')).count(), 1);

        await page.evaluate(() => { window.__loadTask = __musicListFixture.more(); });
        await requested(gate);
        await page.evaluate(() => __musicListFixture.open("T301"));
        assert.deepEqual(await page.evaluate(() => {
          const f = __musicListFixture;
          return { id: f.state.current?.id, attached: f.audio().src.startsWith("blob:"), paused: f.audio().paused };
        }), { id: "T301", attached: true, paused: false });
        assert.equal(await row("T301").count(), 0);
        gate.release();
        await page.evaluate(() => __loadTask);
        assert.equal(await row("T301").and(page.locator('.playing[data-current="true"]')).count(), 1);
        assert.equal(await row("T2").and(page.locator(".playing")).count(), 0);
      } finally { gate.release(); await page.close(); }
    });
    await run("mounted search input/focus survives loading and collapsed result fallback", async () => {
      const page = await newPage(); const gate = hold(url => url.searchParams.get("offset") === "2", data(1, 2, { tracks: [track(3, { title: "Identical", artist: "One Artist" })], hasMore: false }));
      try {
        const body = data(2, 0, { tracks: [track(1, { title: "Identical", artist: "One Artist" }), track(2, { title: "Distinct", artist: "One Artist" })] });
        await page.evaluate(body => __musicListFixture.seed(body, { query: "Artist", searchOpen: true }), body);
        await page.locator(".music-mobile-search-input").focus(); await page.evaluate(() => { window.__searchInput = document.querySelector(".music-mobile-search-input"); window.__loadTask = __musicListFixture.more(); }); await requested(gate);
        assert.equal(await page.evaluate(() => __searchInput.isConnected && document.activeElement === __searchInput), true);
        gate.release(); await page.evaluate(() => __loadTask);
        assert.equal(await page.evaluate(() => __searchInput.isConnected && document.activeElement === __searchInput), true);
        assert.equal(await page.evaluate(() => __musicListFixture.state.data.tracks.length), 2); assert.equal(await page.evaluate(() => __musicListFixture.state.data.rawLoaded), 3);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), 2);
      } finally { gate.release(); await page.close(); }
    });
    await run("track pagination must not disable or relabel lyric pagination", async () => {
      const page = await newPage(), gate = hold(url => url.searchParams.get("offset") === "300", data(1, 300));
      try {
        await page.evaluate(body => __musicListFixture.seed(body, { query: "Synthetic", searchOpen: true, searchScope: "lyrics", lyricSearch: { matches: [{ track: body.tracks[0], timeMs: 1000, text: "Synthetic lyric" }], total: 20, hasMore: true, loading: false, loadingMore: false, error: "" } }), data(300));
        await page.evaluate(() => { window.__loadTask = __musicListFixture.more(); }); await requested(gate);
        const lyricMore = page.locator(".music-mobile-search-result-group-body > .music-mobile-load-more");
        assert.equal(await lyricMore.isDisabled(), false); assert.match(await lyricMore.innerText(), /已显示 1 首/);
        gate.release(); await page.evaluate(() => __loadTask); assert.equal(await lyricMore.isDisabled(), false); assert.match(await lyricMore.innerText(), /已显示 1 首/);
      } finally { gate.release(); await page.close(); }
    });
    await verifyCollectionDetailLayout();
    await verifyPlaylistDetailLayout();
    await verifyMusicSortFilterLayout();
    await verifyAsyncMusicControlFocus();
    await verifyMusicTrackRows();
    await verifyMusicBatchQueue();
    await verifyMusicQueuePagination();
    await verifyPlaylistCreationRecovery();
    await verifyMusicTrackWrites();
    await verifyContainedRows();
    await verifyStartupPlayback();
    await verifyStartupCatalogue();
    await verifyPlaybackTickControls();
    await verifySearchOverviewOwnership();
    await verifyCollectionSearch();
    assert.deepEqual(errors, []); assert.deepEqual(unexpected, []);
    console.log(`PASS Android music list rendering: ${checks} actual Chromium scenarios`);
  } else if (measureOnly) console.log("DIAGNOSTIC legacy rendering only; correctness assertions not run");
  }
} finally {
  for (const gate of gates) gate.release();
  await browser?.close(); await Promise.all([new Promise(resolve => server.close(resolve)), new Promise(resolve => alternateServer.close(resolve))]);
}

function json(res, body, status = 200) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); }

async function verifySearchPaginationStatus() {
  await run("search pagination status: loading and retry preserve the accepted rows and focus", async () => {
    const query = "Synthetic", pageSize = 80, total = 321;
    const matches = offset => url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset;
    const holdPage = offset => hold(matches(offset), data(pageSize, offset, { total }));
    const initial = holdPage(0);
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const gates = [initial];
    const more = page.locator(".music-mobile-list > .music-mobile-load-more");
    const rows = page.locator(".music-mobile-list .music-mobile-track");
    const load = () => more.evaluate(button => button.click());
    const settled = count => page.waitForFunction(count => {
      const { state } = __musicListFixture;
      return !state.loadingMore && state.data.rawLoaded === count;
    }, count);
    try {
      await requested(initial); initial.release(); await page.evaluate(() => __startupTask);
      for (const offset of [80, 160, 240]) {
        const next = holdPage(offset); gates.push(next);
        await load(); await requested(next); next.release(); await settled(offset + pageSize);
      }
      await page.evaluate(() => {
        const list = document.querySelector(".music-mobile-list");
        const rows = [...list.querySelectorAll(".music-mobile-track")];
        const input = document.querySelector(".music-mobile-search-input");
        const summary = document.querySelector(".music-mobile-search-summary-region").firstElementChild;
        const button = list.querySelector(".music-mobile-load-more");
        window.__paginationNodes = { list, rows, input, summary, button };
        window.__paginationCreated = [];
        const createElement = document.createElement.bind(document);
        document.createElement = (...args) => {
          const element = createElement(...args);
          __paginationCreated.push(element);
          return element;
        };
      });
      const measure = () => page.evaluate(() => {
        const { list, rows, input, summary, button } = __paginationNodes;
        const currentRows = [...document.querySelectorAll(".music-mobile-list .music-mobile-track")];
        const currentButton = document.querySelector(".music-mobile-list > .music-mobile-load-more");
        const createdRows = __paginationCreated.filter(node => node.matches(".music-mobile-track")).length;
        window.__paginationCreated = [];
        return {
          createdRows, keptList: list.isConnected && button === currentButton && summary.isConnected
            && rows.length === currentRows.length && rows.every((row, index) => row === currentRows[index]),
          buttonFocused: document.activeElement === currentButton, inputKept: input.isConnected,
          disabled: currentButton.disabled || currentButton.getAttribute("aria-disabled") === "true", label: currentButton.textContent
        };
      });
      const requestStart = requests.length;
      const failure = hold(matches(320), null, "controlled search page error"); gates.push(failure);
      await more.focus(); await page.keyboard.press("Enter"); await requested(failure);
      const loading = await measure();
      await page.keyboard.press("Enter"); // A second activation cannot request this offset again while pending.
      failure.release(); await settled(320);
      const failed = await measure();
      assert.equal(await page.evaluate(() => __musicListFixture.state.loadingMoreFailed && __musicListFixture.state.hasMore), true);

      const retry = hold(matches(320), data(1, 320, { total, hasMore: false })); gates.push(retry);
      if (!failed.buttonFocused) await more.focus();
      await page.keyboard.press("Enter"); await requested(retry);
      const retrying = await measure();
      const attemptedOffsets = requests.slice(requestStart).filter(request => matches(320)(new URL(request, base)));
      assert.equal(attemptedOffsets.length, 2, "only the failing request and its retry may use the same offset");
      await page.locator(".music-mobile-search-input").focus();
      retry.release(); await settled(total);
      assert.equal(await rows.count(), total);
      assert.equal(await rows.last().getAttribute("data-track-id"), "T321");
      assert.equal(await more.count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement === __paginationNodes.input), true);

      const accepted = await page.evaluate(() => {
        const { list, rows } = __paginationNodes;
        const currentRows = [...document.querySelectorAll(".music-mobile-list .music-mobile-track")];
        return { createdRows: __paginationCreated.filter(node => node.matches(".music-mobile-track")).length,
          keptList: list === currentRows[0]?.closest(".music-mobile-list"),
          keptRows: rows.filter((row, index) => row === currentRows[index]).length };
      });

      console.log(`MEASURE Android music search pagination status: ${JSON.stringify({ loading, failed, retrying, accepted })}`);
      const preserved = { createdRows: 0, keptList: true, buttonFocused: true, inputKept: true };
      assert.deepEqual(loading, { ...preserved, disabled: true, label: "正在加载…" });
      assert.deepEqual(failed, { ...preserved, disabled: false, label: "加载失败，点击重试" });
      assert.deepEqual(retrying, loading);
      assert.deepEqual(accepted, { createdRows: 1, keptList: true, keptRows: 320 }, "accepted continuation must keep the old rows and render just its new song");
    } finally { for (const gate of gates) gate.release(); await page.close(); }
  });

  await run("search pagination status: a retired query failure cannot alter the current pending button", async () => {
    const older = "Previous songs", current = "Current songs";
    const params = query => ({ mode: "library", dashboard: "0", query, searchScope: "songs" });
    const matches = (query, offset) => url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset;
    const olderHead = hold(matches(older, 0), data(2, 0));
    const olderTail = hold(matches(older, 2), null, "retired query page error");
    const currentHead = hold(matches(current, 0), data(2, 10));
    const currentTail = hold(matches(current, 2), data(1, 12, { hasMore: false }));
    const page = await newPage({ waitReady: false, ignoreAbort: true, params: params(older) });
    const more = page.locator(".music-mobile-list > .music-mobile-load-more");
    try {
      await requested(olderHead); olderHead.release(); await page.evaluate(() => __startupTask);
      await page.evaluate(() => { window.__retiredSearchPage = __musicListFixture.more(); });
      await requested(olderTail);
      await page.evaluate(params => { window.__currentSearch = __musicListFixture.route(params); }, params(current));
      await requested(currentHead); currentHead.release(); await page.evaluate(() => __currentSearch);
      await more.focus(); await page.keyboard.press("Enter"); await requested(currentTail);
      await more.evaluate(button => { window.__currentSearchMore = button; });
      olderTail.release(); await page.evaluate(() => __retiredSearchPage);
      assert.deepEqual(await more.evaluate(button => {
        const { state } = __musicListFixture;
        return { sameButton: button === __currentSearchMore, label: button.textContent,
          query: state.query, pending: state.loadingMore, failed: state.loadingMoreFailed };
      }), { sameButton: true, label: "正在加载…", query: current, pending: true, failed: false });
      currentTail.release(); await more.waitFor({ state: "detached" });
      assert.deepEqual(await page.locator(".music-mobile-list .music-mobile-track").evaluateAll(rows => rows.map(row => row.dataset.trackId)),
        ["T11", "T12", "T13"]);
    } finally { for (const gate of [olderHead, olderTail, currentHead, currentTail]) gate.release(); await page.close(); }
  });

  await run("search pagination: accepted groups update their representatives and versions in place", async () => {
    const query = "Synthetic mixed groups";
    const head = [track(1, { title: "Version Suite (Live)" }), track(2, { title: "Version Suite (Remix)" }),
      track(3, { title: "Duplicate Song" }), track(4), track(5, { title: "Solo Song" }), track(6), track(7)];
    const tail = [track(8, { title: "Version Suite" }), track(9, { title: "Duplicate Song", favorite: true }),
      track(10, { title: "Solo Song (Acoustic)" }), track(11)];
    const read = (offset, tracks) => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset,
    data(0, 0, { tracks, offset, total: 12, catalogueRevision: "mixed-groups-scan" }));
    const first = read(0, head), next = read(head.length, tail);
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const list = page.locator(".music-mobile-search-song-results > .music-mobile-list");
    const row = id => list.locator(`.music-mobile-track[data-track-id="${id}"]`);
    const more = list.locator(".music-mobile-load-more");
    const toggleFor = id => row(id).locator(".music-mobile-search-version-toggle");
    const choices = () => list.locator(".music-mobile-search-version-list .music-mobile-search-version-choice").evaluateAll(buttons =>
      buttons.map(button => [button.dataset.trackVersionId, button.querySelector("strong").textContent]));
    try {
      await requested(first); first.release(); await page.evaluate(() => __startupTask);
      await toggleFor("T1").evaluate(button => button.click());
      assert.deepEqual(await choices(), [["T1", "现场版"], ["T2", "Remix"]]);
      await row("T4").focus();
      await list.evaluate(element => {
        const unchanged = ["T4", "T6", "T7"].map(id => element.querySelector(`[data-track-id="${id}"]`));
        window.__mixedSearchAppend = { list: element, unchanged, created: [] };
        const createElement = document.createElement.bind(document);
        document.createElement = (...args) => {
          const node = createElement(...args);
          __mixedSearchAppend.created.push(node);
          return node;
        };
      });
      await more.evaluate(button => button.click());
      await requested(next); next.release();
      await page.waitForFunction(count => !__musicListFixture.state.loadingMore && __musicListFixture.state.data.rawLoaded === count, head.length + tail.length);

      const result = await list.evaluate(element => {
        const { unchanged, list, created } = __mixedSearchAppend;
        const rows = [...element.querySelectorAll(".music-mobile-track")];
        return {
          sameList: list === element,
          keptRows: unchanged.filter(node => rows.includes(node)).length,
          focus: document.activeElement === unchanged[0],
          createdRows: created.filter(node => node.matches(".music-mobile-track")).length,
          rows: rows.map(row => [row.dataset.trackId, row.dataset.trackIndex, row.querySelector(".music-mobile-track-index").textContent])
        };
      });
      assert.deepEqual(result.rows, ["T8", "T9", "T4", "T5", "T6", "T7", "T11"].map((id, index) => [id, String(index), `0${index + 1}`]));
      assert.equal(await row("T9").getAttribute("aria-label"), "播放 Duplicate Song，已合并 2 个相同文件");
      assert.equal(await toggleFor("T8").getAttribute("aria-expanded"), "true");
      assert.equal(await toggleFor("T5").textContent(), "2 个版本");
      assert.deepEqual(await choices(), [["T8", "原版"], ["T1", "现场版"], ["T2", "Remix"]]);
      assert.equal(await more.textContent(), "加载更多（已显示 7 首）");
      assert.equal(await page.locator(".music-mobile-search-song-results > .music-mobile-search-result-group-head small").textContent(), "7 首歌曲 · 2 组多版本");
      console.log(`MEASURE Android music search mixed append: ${JSON.stringify(result)}`);
      assert.equal(result.sameList && result.focus, true);
      assert.equal(result.keptRows, 3);
      assert.ok(result.createdRows <= 4, "only the three changed groups and the new group can need rows");
    } finally { first.release(); next.release(); await page.close(); }
  });

  await run("search pagination: changed group keys renumber a reused row without losing focus", async () => {
    const query = "Echo split";
    const head = [track(1, { title: "Echo (Live)" }), track(2), track(3, { title: "Echo (Remix)" }), track(4)];
    const tail = [track(5, { title: "Echo (Li·ve)", favorite: true })];
    const read = (offset, tracks, hasMore) => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset,
      data(0, 0, { tracks, offset, total: 5, catalogueRevision: "split-groups-scan", hasMore }));
    const first = read(0, head, true), next = read(head.length, tail, false);
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const rows = page.locator(".music-mobile-search-song-results .music-mobile-track");
    const numbers = () => rows.evaluateAll(nodes => nodes.map(row =>
      [row.dataset.trackId, row.dataset.trackIndex, row.querySelector(".music-mobile-track-index").textContent]));
    try {
      await requested(first); first.release(); await page.evaluate(() => __startupTask);
      assert.deepEqual(await numbers(), [["T1", "0", "01"], ["T2", "1", "02"], ["T4", "2", "03"]]);
      assert.equal(await page.locator(".music-mobile-search-version-toggle").count(), 1);
      await rows.last().evaluate(row => {
        window.__numberedSearchRow = row;
        row.focus();
      });
      const more = page.locator(".music-mobile-search-song-results .music-mobile-load-more");
      await more.evaluate(button => button.click());
      await requested(next); next.release(); await more.waitFor({ state: "detached" });
      assert.deepEqual(await numbers(), [["T5", "0", "01"], ["T2", "1", "02"], ["T3", "2", "03"], ["T4", "3", "04"]]);
      assert.equal(await page.locator(".music-mobile-search-version-toggle").count(), 0);
      assert.equal(await rows.last().evaluate(row => row === __numberedSearchRow && row === document.activeElement), true);
    } finally { first.release(); next.release(); await page.close(); }
  });

  await run("search pagination: a changed correction refreshes existing highlights", async () => {
    const query = "Synthetic";
    const read = (offset, body) => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset, body);
    const first = read(0, data(2, 0, { catalogueRevision: "same-correction-scan" }));
    const next = read(2, data(1, 2, { catalogueRevision: "same-correction-scan", correctedQuery: "Track", hasMore: false }));
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const oldRow = page.locator('.music-mobile-list .music-mobile-track[data-track-id="T1"]');
    const mark = oldRow.locator(".music-mobile-track-title-line strong mark");
    const more = page.locator(".music-mobile-search-song-results .music-mobile-load-more");
    try {
      await requested(first); first.release(); await page.evaluate(() => __startupTask);
      assert.equal(await mark.textContent(), "Synthetic");
      await more.evaluate(button => button.click());
      await requested(next); next.release(); await more.waitFor({ state: "detached" });
      assert.equal(await mark.textContent(), "Track");
      assert.match(await page.locator(".music-mobile-search-sort-hint").textContent(), /已自动纠正为“Track”/u);
    } finally { first.release(); next.release(); await page.close(); }
  });

  await run("search pagination: marks the current choice while its audio is pending", async () => {
    const query = "Version Suite";
    const matches = offset => url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset;
    const song = track(2, { title: "Version Suite (Remix)" });
    const first = hold(matches(0), data(0, 0, { tracks: [track(1, { title: query }), song], total: 3 }));
    const next = hold(matches(2), data(1, 2, { total: 3, hasMore: false }));
    const detail = hold(url => url.pathname === "/api/music/tracks/T2", { track: song, lyrics: [] });
    const audio = hold(url => url.pathname === "/synthetic/audio/2");
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const more = page.locator(".music-mobile-search-song-results .music-mobile-load-more");
    const toggle = page.locator(".music-mobile-search-version-toggle");
    const choice = page.locator('.music-mobile-search-version-choice[data-track-version-id="T2"]');
    const active = () => choice.evaluate(button => button.classList.contains("active"));
    try {
      await requested(first); first.release(); await page.evaluate(() => __startupTask);
      await toggle.evaluate(button => button.click());
      await more.evaluate(button => button.click()); await requested(next);
      await choice.evaluate(button => button.click());
      await requested(detail); detail.release(); await requested(audio);
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2");
      assert.equal(await active(), false, "fixture page settles between the detail and audio responses");
      next.release(); await more.waitFor({ state: "detached" });
      assert.equal(await active(), true, "settled search results must show which version is selected");
      assert.deepEqual(await page.locator(".music-mobile-search-song-results .music-mobile-track").evaluateAll(rows => rows.map(row => row.dataset.trackId)), ["T1", "T3"]);
      assert.deepEqual(await page.evaluate(() => [__musicListFixture.state.current?.id, __musicListFixture.audio().paused]), ["T2", true]);
      audio.release();
      await page.waitForFunction(() => !__musicListFixture.audio().paused);
    } finally { for (const gate of [first, next, detail, audio]) gate.release(); await page.close(); }
  });
}

async function verifySearchVersionFacts() {
  await run("search version recognition: page appends and version controls reuse unchanged track facts", async () => {
    const pageSize = 80, pageCount = 4, total = pageSize * pageCount;
    const query = "Version facts", artist = "Version Facts Fixture Artist";
    const pages = Array.from({ length: pageCount }, (_, index) => {
      const offset = index * pageSize;
      const tracks = Array.from({ length: pageSize }, (_, row) => track(offset + row + 1, { artist }));
      if (index === 0) {
        tracks[0].title = "Fixture Suite (Live)";
        tracks[1].title = "Fixture Suite";
        tracks[2].title = "Fixture Suite (Remix)";
      }
      return data(0, 0, { tracks, total: total + 1, offset, limit: pageSize, catalogueRevision: "version-facts-scan" });
    });
    const readPage = (index, body = pages[index]) => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === index * pageSize, body);
    const held = [readPage(0)], page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    try {
      await requested(held[0]);
      await page.evaluate(artist => {
        const normalize = String.prototype.normalize;
        const createElement = document.createElement.bind(document);
        window.__versionArtistNormalizations = 0;
        window.__versionGroupReads = 0;
        window.__versionGroupsBuilt = 0;
        String.prototype.normalize = function (form) {
          if (form === "NFKC" && String(this) === artist && new Error().stack.includes("/modules/music/track-versions.js")) __versionArtistNormalizations++;
          return normalize.call(this, form);
        };
        document.createElement = (...args) => {
          const element = createElement(...args);
          window.__versionToggleCreated?.push(element);
          return element;
        };
      }, artist);
      held[0].release(); await page.evaluate(() => __startupTask);
      const counts = [], settled = count => page.waitForFunction(count => !__musicListFixture.state.loadingMore && __musicListFixture.state.data.rawLoaded === count, count);
      const input = page.locator(".music-mobile-search-input");
      const focusInput = () => input.evaluate(element => { window.__versionFactsInput = element; element.focus(); });
      const inputStillFocused = () => page.evaluate(() => document.activeElement === __versionFactsInput && __versionFactsInput.isConnected);
      const loadMore = () => page.locator(".music-mobile-list .music-mobile-load-more").evaluate(button => button.click());
      const toggle = page.locator(".music-mobile-list .music-mobile-search-version-toggle");
      const choiceButtons = page.locator(".music-mobile-list .music-mobile-search-version-list .music-mobile-search-version-choice");
      const choices = () => choiceButtons.evaluateAll(buttons => buttons.map(button => [button.dataset.trackVersionId, button.querySelector("strong").textContent]));
      const observeToggle = () => toggle.evaluate(button => {
        const list = button.closest(".music-mobile-list");
        const primary = button.closest(".music-mobile-track");
        const group = primary.closest(".music-mobile-search-track-version-group");
        const unrelated = list.querySelector('.music-mobile-track[data-track-id="T4"]');
        window.__versionToggleNodes = { list, primary, group, unrelated, button };
        window.__versionToggleCreated = [];
      });
      const measureToggle = () => toggle.evaluate(button => {
        const list = button.closest(".music-mobile-list");
        const primary = button.closest(".music-mobile-track");
        const group = primary.closest(".music-mobile-search-track-version-group");
        const unrelated = list.querySelector('.music-mobile-track[data-track-id="T4"]');
        const before = window.__versionToggleNodes;
        const createdRows = window.__versionToggleCreated.filter(element => element.matches(".music-mobile-track")).length;
        window.__versionToggleCreated = null;
        return {
          createdRows,
          keptNodes: list === before.list && primary === before.primary && group === before.group
            && !!unrelated && unrelated === before.unrelated && button === before.button,
          expanded: button.getAttribute("aria-expanded"),
          toggleFocused: document.activeElement === button
        };
      });
      const pageToggles = [];
      await focusInput();
      for (let index = 0; index < pageCount; index++) {
        if (index) {
          const next = readPage(index); held.push(next);
          await loadMore();
          await requested(next); next.release(); await settled((index + 1) * pageSize);
        }
        const [before, groupReads, groupsBuilt] = await page.evaluate(() => [__versionArtistNormalizations, __versionGroupReads, __versionGroupsBuilt]);
        assert.deepEqual(await page.locator(".music-mobile-list .music-mobile-track").evaluateAll(rows => rows.map(row => row.dataset.trackId)),
          ["T2", ...pages.slice(0, index + 1).flatMap(page => page.tracks).slice(3).map(track => track.id)]);
        await observeToggle();
        await toggle.evaluate(button => button.click());
        const expanded = await measureToggle();
        assert.deepEqual(await choices(), [["T2", "原版"], ["T1", "现场版"], ["T3", "Remix"]]);
        await observeToggle();
        await toggle.evaluate(button => button.click());
        const collapsed = await measureToggle();
        const [after, afterGroupReads, afterGroupsBuilt] = await page.evaluate(() => [__versionArtistNormalizations, __versionGroupReads, __versionGroupsBuilt]);
        pageToggles.push([expanded, collapsed]);
        counts.push({ normalizations: before, toggle: after - before, groupReads, groupsBuilt,
          toggleGroupReads: afterGroupReads - groupReads, toggleGroupsBuilt: afterGroupsBuilt - groupsBuilt });
        assert.equal(await inputStillFocused(), true);
      }
      console.log(`MEASURE Android music search version recognition: ${JSON.stringify({ pages: pageCount, rawTracks: total, counts })}`);
      await toggle.focus(); await observeToggle();
      await page.keyboard.press("Enter"); const keyboardExpand = await measureToggle();
      assert.deepEqual(await choices(), [["T2", "原版"], ["T1", "现场版"], ["T3", "Remix"]]);
      await observeToggle();
      await page.keyboard.press("Space"); const keyboardCollapse = await measureToggle();
      assert.deepEqual(await choices(), []);
      console.log(`MEASURE Android music search version toggles: ${JSON.stringify({ pages: pageToggles, keyboard: [keyboardExpand, keyboardCollapse] })}`);

      const detail = hold(url => url.pathname === "/api/music/tracks/T2", { track: pages[0].tracks[1], lyrics: [] });
      const changed = readPage(pageCount, data(0, total, { catalogueRevision: "new-version-facts-scan", hasMore: false }));
      const [live, original, remix] = pages[0].tracks;
      const fresh = readPage(0, data(0, 0, { tracks: [live, original, { ...remix, title: "Fixture Suite (Acoustic)" }],
        total: 3, catalogueRevision: "new-version-facts-scan", hasMore: false }));
      held.push(detail, changed, fresh);
      await toggle.evaluate(button => button.click());
      await choiceButtons.filter({ hasText: "原版" }).evaluate(button => button.click());
      await requested(detail); detail.release();
      await page.waitForFunction(() => !__musicListFixture.state.loading && __musicListFixture.state.current?.id === "T2" && !__musicListFixture.audio().paused);
      await page.evaluate(() => {
        const fixture = __musicListFixture;
        fixture.audio().currentTime = 41;
        window.__versionFactsPlayback = { queue: fixture.state.queue, audio: fixture.audio() };
      });
      await focusInput();
      await toggle.evaluate(button => { window.__previousVersionToggle = button; });
      await loadMore(); await requested(changed); changed.release();
      await requested(fresh); fresh.release(); await settled(3);
      assert.equal(await toggle.evaluate(button => {
        const old = window.__previousVersionToggle;
        if (old.isConnected) return false;
        old.click();
        return button.isConnected && button.getAttribute("aria-expanded") === "true";
      }), true, "a toggle retired by a catalogue rebase cannot alter the current version group");
      assert.equal(await page.locator(".music-mobile-list .music-mobile-search-track-version-group .music-mobile-track").getAttribute("data-track-id"), "T2");
      assert.deepEqual(await choices(), [["T2", "原版"], ["T3", "不插电"], ["T1", "现场版"]]);
      assert.equal(await choiceButtons.filter({ hasText: "原版" }).evaluate(button => button.classList.contains("active")), true);
      assert.equal(await inputStillFocused(), true);
      assert.deepEqual(await page.evaluate(() => {
        const fixture = __musicListFixture, previous = __versionFactsPlayback;
        return [fixture.state.current?.id, fixture.state.queue === previous.queue, fixture.audio() === previous.audio, fixture.audio().currentTime, fixture.audio().paused];
      }), ["T2", true, true, 41, false]);

      assert.ok(counts[0].normalizations >= pageSize, "recognition instrumentation must observe the first page");
      assert.ok(counts[0].groupReads >= pageSize, "group membership instrumentation must observe the first page");
      assert.ok(counts[0].groupsBuilt >= pageSize - 2, "group materialization instrumentation must observe the first page");
      for (const [index, count] of counts.entries()) {
        assert.ok(count.normalizations <= (index + 1) * pageSize * 2, "unchanged visible tracks must reuse their version facts");
        assert.equal(count.toggle, 0, "expanding and collapsing versions must reuse their facts");
        assert.equal(count.toggleGroupReads, 0, "expanding and collapsing must reuse grouped version membership");
        assert.equal(count.toggleGroupsBuilt, 0, "expanding and collapsing must reuse version groups");
        if (index) {
          assert.ok(count.groupReads - counts[index - 1].groupReads <= pageSize,
            "an accepted continuation should read version membership only for the incoming tracks");
          assert.ok(count.groupsBuilt - counts[index - 1].groupsBuilt <= pageSize,
            "an accepted continuation should materialize only the changed groups");
        }
      }
      const expand = { createdRows: 0, keptNodes: true, expanded: "true", toggleFocused: false };
      const collapse = { ...expand, expanded: "false" };
      for (const states of pageToggles) assert.deepEqual(states, [expand, collapse], "only the activated group's choices should change");
      assert.deepEqual([keyboardExpand, keyboardCollapse], [{ ...expand, toggleFocused: true }, { ...collapse, toggleFocused: true }],
        "Enter and Space must keep the mounted version toggle focused");
    } finally { for (const gate of held) { gate.release(); gates.delete(gate); } await page.close(); }
  });
}

async function verifySearchVersionChoiceStrategy() {
  await run("search versions: expanded and best-match choices rank the group only once per list", async () => {
    const count = 64;
    const query = "Quality Loop";
    const tracks = Array.from({ length: count }, (_, index) => track(index + 1, {
      title: index === 0 ? query : `${query} (Live)`, durationMs: 180_000 + index * 3_000,
      codec: `Version quality probe ${index + 1} ${index === count - 1 ? "flac" : "mp3"}`,
      searchMatch: { scores: { title: index === 2 ? 500 : 100 } }
    }));
    const ids = tracks.map(track => track.id);
    const qualityWinner = tracks.at(-1).id;
    const chosenTrack = tracks[1];
    const measured = {};
    for (const scope of ["songs", "all"]) {
      const head = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query,
        data(0, 0, { tracks, total: count, hasMore: false }));
      const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: scope } });
      const parent = scope === "songs" ? ".music-mobile-search-version-list" : ".music-mobile-search-version-rail";
      const choices = page.locator(`${parent} .music-mobile-search-version-choice`);
      const preferred = () => choices.and(page.locator(".preferred")).evaluateAll(buttons => buttons.map(button => [
        button.dataset.trackVersionId, button.querySelector("i")?.textContent
      ]));
      let detail;
      try {
        await requested(head); head.release(); await page.evaluate(() => __startupTask);
        measured[scope] = await page.evaluate(scope => {
          const fixture = __musicListFixture;
          const lowerCase = String.prototype.toLocaleLowerCase;
          let ranks = 0;
          String.prototype.toLocaleLowerCase = function (...args) {
            if (String(this).startsWith("Version quality probe ")) ranks++;
            return lowerCase.apply(this, args);
          };
          try {
            fixture.state.versionStrategy = "quality";
            fixture.state.rememberVersionChoices = false;
            fixture.render();
            if (scope === "songs") {
              ranks = 0;
              document.querySelector(".music-mobile-search-version-toggle").click();
            }
            return ranks;
          } finally { String.prototype.toLocaleLowerCase = lowerCase; }
        }, scope);
        assert.deepEqual(await choices.evaluateAll(buttons => buttons.map(button => [
          button.dataset.trackVersionId, button.querySelector("strong").textContent, button.classList.contains("is-compact")
        ])), ids.map((id, index) => [id, index === 0 ? "原版" : "现场版", scope === "all"]));
        assert.deepEqual(await preferred(), [[qualityWinner, "无损优先"]]);

        await page.evaluate(() => { __musicListFixture.state.rememberVersionChoices = true; });
        detail = hold(url => url.pathname === `/api/music/tracks/${chosenTrack.id}`, { track: chosenTrack, lyrics: [] });
        const chosen = choices.and(page.locator(`[data-track-version-id="${chosenTrack.id}"]`));
        await chosen.evaluate(button => button.click());
        await requested(detail); detail.release();
        await page.waitForFunction(id => __musicListFixture.state.current?.id === id && !__musicListFixture.audio().paused, chosenTrack.id);
        await chosen.and(page.locator(".active.preferred")).waitFor();
        assert.deepEqual(await preferred(), [[chosenTrack.id, "已记住"]]);
        const remembered = await page.evaluate(() => JSON.parse(localStorage.getItem("fanhao.android.music.versionPreferences")));
        assert.equal(Object.values(remembered)[0]?.trackId, chosenTrack.id);

        await page.evaluate(() => {
          const fixture = __musicListFixture;
          const key = Object.keys(fixture.state.versionPreferences)[0];
          fixture.state.versionPreferences = { [key]: { trackId: "retired-version" } };
          fixture.render();
        });
        assert.deepEqual(await preferred(), [[qualityWinner, "无损优先"]]);
        assert.equal(await chosen.and(page.locator(".active")).count(), 1, "the active version can differ from the quality preference");
        if (scope === "all") {
          await page.evaluate(() => {
            __musicListFixture.state.versionStrategy = "smart";
            __musicListFixture.render();
          });
          assert.deepEqual(await preferred(), [[tracks[0].id, "智能选择"]]);
          assert.match(await page.locator(".music-mobile-search-best-match small").textContent(), /智能选择 · 现场版/u);
        }
      } finally {
        for (const gate of [head, detail]) { gate?.release(); gates.delete(gate); }
        await page.close();
      }
    }
    console.log(`MEASURE Android music search version quality ranks: ${JSON.stringify({ versions: count, ...measured })}`);
    assert.equal(measured.songs, count, "the expanded choice list ranks each candidate once");
    // The overview also renders a card label and the separate song-preview row.
    assert.ok(measured.all >= count && measured.all <= count * 4,
      "the best-match choices, best card and preview row each resolve their own presentation at most once");
  });
}

async function verifySearchDedupPagination() {
  await run("search dedup pagination: grouping work follows only the newly loaded tracks", async () => {
    const pageSize = 80, pageCount = 12, total = pageSize * pageCount;
    const query = "Mix pagination budget", artist = "Grouping Budget Fixture Artist";
    const pages = Array.from({ length: pageCount }, (_, index) => {
      const offset = index * pageSize;
      const tracks = Array.from({ length: pageSize }, (_, row) => track(offset + row + 1, { artist }));
      Object.assign(tracks[0], {
        title: index % 2 ? "Ｍｉｘ··Ｔｗｉｎ" : "Mix Twin", favorite: index % 3 === 1,
        rating: index % 5, playCount: index * 2
      });
      return data(0, 0, { tracks, total, offset, limit: pageSize, catalogueRevision: "unchanged-scan", hasMore: index < pageCount - 1 });
    });
    const readPage = index => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === index * pageSize, pages[index]);
    const held = [readPage(0)], page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    try {
      await requested(held[0]);
      await page.evaluate(artist => {
        const normalize = String.prototype.normalize;
        window.__searchGroupingKeys = 0;
        String.prototype.normalize = function (form) {
          if (form === "NFKC" && String(this) === artist && new Error().stack.includes("normalizeDuplicateText")) __searchGroupingKeys++;
          return normalize.call(this, form);
        };
      }, artist);
      held[0].release(); await page.evaluate(() => __startupTask);
      await page.locator(".music-mobile-search-input").evaluate(input => { window.__groupingInput = input; input.focus(); });
      const counts = [];
      let representative = pages[0].tracks[0];
      const identityScore = item => (item.favorite ? 100 : 0) + item.rating;
      const versions = [], unique = [];
      for (const [index, body] of pages.entries()) {
        if (index) {
          const next = readPage(index); held.push(next);
          await page.locator(".music-mobile-list .music-mobile-load-more").evaluate(button => button.click());
          await requested(next); next.release();
          await page.waitForFunction(count => !__musicListFixture.state.loadingMore && __musicListFixture.state.data.rawLoaded === count, (index + 1) * pageSize);
        }
        const [version, ...newTracks] = body.tracks;
        versions.push(version); unique.push(...newTracks.map(track => track.id));
        if (identityScore(version) > identityScore(representative)) representative = version;
        const actual = await page.evaluate(() => {
          const { tracks, rawLoaded } = __musicListFixture.state.data;
          const winner = tracks[0];
          return { ids: tracks.map(track => track.id), rawLoaded,
            group: { versions: winner.duplicateIds || [winner.id], count: winner.duplicateCount || 1,
              favorite: !!winner.favorite, rating: winner.rating, playCount: winner.playCount },
            query: __musicListFixture.state.query, focus: document.activeElement === __groupingInput && __groupingInput.isConnected,
            keys: __searchGroupingKeys };
        });
        counts.push(actual.keys);
        assert.deepEqual(actual.ids, [representative.id, ...unique]);
        assert.equal(actual.rawLoaded, (index + 1) * pageSize);
        assert.deepEqual(actual.group, { versions: versions.map(track => track.id), count: versions.length,
          favorite: versions.some(track => track.favorite), rating: Math.max(...versions.map(track => track.rating)), playCount: version.playCount });
        assert.equal(actual.query, query);
        assert.equal(actual.focus, true, "incremental search must keep the mounted search input focused");
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").first().getAttribute("data-track-id"), representative.id);
      }
      console.log(`MEASURE Android music search grouping: ${JSON.stringify({ pages: pageCount, rawTracks: total, cumulativeKeys: counts })}`);
      assert.deepEqual(counts, pages.map((_, index) => (index + 1) * pageSize), "grouping key reads must be linear in the accepted raw tracks");
    } finally { for (const gate of held) { gate.release(); gates.delete(gate); } await page.close(); }
  });

  await run("search dedup pagination: a confirmed favorite and then a rescan rebuild the active groups", async () => {
    const query = "Mix after rescan";
    const version = (id, extra = {}) => track(id, { title: "Shared mix", ...extra });
    const result = (tracks, offset, total, catalogueRevision, hasMore) => data(0, 0, {
      tracks, offset, total, limit: 80, catalogueRevision, hasMore
    });
    const read = (offset, body) => hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === query
      && Number(url.searchParams.get("offset") || 0) === offset, body);
    const oldFirst = read(0, result([version(1, { favorite: true, rating: 1 }), track(2)], 0, 6, "old-scan", true));
    const oldTail = read(2, result([version(3, { rating: 5, playCount: 38 }), track(4)], 2, 6, "old-scan", true));
    const afterFavorite = read(4, result([track(5)], 4, 6, "old-scan", true));
    const changed = read(5, result([], 5, 3, "new-scan", false));
    const fresh = read(0, result([version(901), version(902, { fileName: "T902.flac", rating: 1 }), track(903)], 0, 3, "new-scan", false));
    const held = [oldFirst, oldTail, afterFavorite, changed, fresh];
    const page = await newPage({ waitReady: false, params: { mode: "library", dashboard: "0", query, searchScope: "songs" } });
    const more = () => page.locator(".music-mobile-list .music-mobile-load-more").evaluate(button => button.click());
    const settled = count => page.waitForFunction(count => !__musicListFixture.state.loadingMore && __musicListFixture.state.data.rawLoaded === count, count);
    try {
      const writes = [];
      await page.route("**/api/music/tracks/T1/favorite", route => {
        assert.equal(route.request().method(), "POST");
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { track: version(1, { favorite: false, rating: 1 }) } });
      });
      await requested(oldFirst); oldFirst.release(); await page.evaluate(() => __startupTask);
      await more(); await requested(oldTail); oldTail.release(); await settled(4);
      await page.evaluate(async () => {
        const fixture = __musicListFixture;
        await fixture.open("T2");
        fixture.audio().currentTime = 41;
        const input = document.querySelector(".music-mobile-search-input");
        input.focus();
        window.__priorGrouping = { data: fixture.state.data, queue: fixture.state.queue, audio: fixture.audio(), input };
      });
      assert.equal(await page.locator(".music-mobile-list .music-mobile-track").first().getAttribute("data-track-id"), "T1");
      await page.locator('.music-mobile-list .music-mobile-track[data-track-id="T1"] .track-favorite').evaluate(button => button.click());
      await page.waitForFunction(() => __musicListFixture.state.data.rawTracks[0].favorite === false);
      assert.deepEqual(writes, [{ favorite: false }]);
      await more(); await requested(afterFavorite); afterFavorite.release(); await settled(5);
      assert.deepEqual(await page.evaluate(() => {
        const winner = __musicListFixture.state.data.tracks[0];
        return [winner.id, winner.duplicateIds, winner.favorite, winner.rating, winner.playCount];
      }), ["T3", ["T1", "T3"], false, 5, 38], "the next accepted page must re-elect the group after a confirmed preference write");
      await page.evaluate(() => { __priorGrouping.data = __musicListFixture.state.data; });
      await more(); await requested(changed); changed.release(); await requested(fresh);
      assert.equal(await page.evaluate(() => __musicListFixture.state.data === __priorGrouping.data), true);
      fresh.release(); await settled(3);
      const actual = await page.evaluate(() => {
        const fixture = __musicListFixture, { tracks, catalogueRevision } = fixture.state.data;
        const winner = tracks[0], old = __priorGrouping;
        return { ids: tracks.map(track => track.id), versions: winner.duplicateIds,
          favorite: winner.favorite, rating: winner.rating, playCount: winner.playCount, catalogueRevision,
          query: fixture.state.query, focus: document.activeElement === old.input && old.input.isConnected,
          playback: [fixture.state.current?.id, fixture.state.queue === old.queue, fixture.audio() === old.audio, fixture.audio().currentTime] };
      });
      assert.deepEqual(actual, { ids: ["T902", "T903"], versions: ["T901", "T902"], favorite: false, rating: 1, playCount: 0,
        catalogueRevision: "new-scan", query, focus: true, playback: ["T2", true, true, 41] });
      assert.deepEqual(await page.locator(".music-mobile-list .music-mobile-track").evaluateAll(rows => rows.map(row => row.dataset.trackId)), actual.ids);
    } finally { for (const gate of held) { gate.release(); gates.delete(gate); } await page.close(); }
  });
}

async function verifyCatalogueRevisionPagination() {
  const matches = (resource, offset) => url => url.pathname === `/api/music/${resource}` && Number(url.searchParams.get("offset") || 0) === offset;
  const begin = page => page.evaluate(() => { window.__loadTask = __musicListFixture.more().then(() => null, error => error.message); });
  const trackRows = page => page.locator(".music-mobile-list .music-mobile-track");

  await run("catalogue revision: a scan insertion repairs the prefix and preserves playback", async () => {
    const page = await newPage();
    const inserted = track(999), newer = "scan:new";
    const prefix = data(80, 0, { tracks: [inserted, ...data(79).tracks], catalogueRevision: newer, total: 82 });
    const tail = data(2, 79, { catalogueRevision: newer, total: 82, hasMore: false });
    const changed = hold(matches("tracks", 80), tail);
    const rebase = hold(matches("tracks", 0), prefix);
    const continuation = hold(matches("tracks", 80), tail);
    try {
      await page.evaluate(async body => {
        const f = __musicListFixture;
        f.seed(body);
        await f.open("T1");
        f.audio().currentTime = 41;
        window.__beforeScan = { audio: f.audio(), queue: f.state.queue, row: document.querySelector('.music-mobile-track[data-track-id="T1"]') };
        window.__loadTask = f.more();
      }, data(80, 0, { catalogueRevision: "scan:old" }));
      await requested(changed); changed.release();
      await Promise.race([requested(rebase), page.evaluate(() => __loadTask)]);
      const visible = () => trackRows(page).evaluateAll(rows => rows.map(row => row.dataset.trackId));
      assert.equal(rebase.used, true, `a changed catalogue must reread the prefix; visible first was ${(await visible())[0]}`);
      assert.equal(await page.evaluate(() => __beforeScan.row.isConnected), true);
      rebase.release(); await requested(continuation);
      assert.equal(await page.evaluate(() => __beforeScan.row.isConnected), true);
      continuation.release(); await page.evaluate(() => __loadTask);
      assert.deepEqual(await visible(), [inserted.id, ...data(79).tracks.map(item => item.id), ...tail.tracks.map(item => item.id)]);
      assert.deepEqual(await page.evaluate(() => {
        const f = __musicListFixture, before = __beforeScan;
        return [f.state.data.rawLoaded, f.state.hasMore, f.audio() === before.audio, f.state.queue === before.queue, f.audio().currentTime, f.audio().paused];
      }), [82, false, true, true, 41, false]);
    } finally { changed.release(); rebase.release(); continuation.release(); await page.close(); }
  });

  for (const mode of ["artists", "albums"]) await run(`catalogue revision: ${mode} replaces a deleted prefix`, async () => {
    const page = await newPage();
    const kind = mode === "artists" ? "artist" : "album";
    const item = id => ({ id, name: `条目 ${id}`, title: `条目 ${id}`, trackCount: 1 });
    const old = { [mode]: [item("old"), item("keep")], tracks: [], hasMore: true, total: 3,
      summary: { ...summary, scannedAt: "first" } };
    const newSummary = { ...summary, scannedAt: mode === "artists" ? "second" : "first" };
    const fresh = { [mode]: [item("keep"), item("head")], hasMore: false, total: 2, summary: newSummary,
      ...(mode === "albums" ? { catalogueRevision: "opaque:new" } : {}) };
    const changed = hold(matches(mode, 2), { ...fresh, [mode]: [] });
    const prefix = hold(matches(mode, 0), fresh);
    try {
      await page.evaluate(({ mode, old }) => { __musicListFixture.seed(old, { mode }); }, { mode, old });
      const rows = page.locator(`.music-mobile-collection-${kind}-row`);
      const oldRow = await rows.filter({ hasText: "条目 old" }).elementHandle();
      await page.locator(".music-mobile-load-more").click();
      await requested(changed); changed.release(); await requested(prefix);
      assert.equal(await oldRow.evaluate(row => row.isConnected), true);
      prefix.release(); await rows.filter({ hasText: "条目 head" }).waitFor();
      assert.equal(await rows.filter({ hasText: "条目 old" }).count(), 0);
      assert.equal(await rows.count(), 2);
      assert.equal(await page.locator(".music-mobile-load-more").count(), 0);
    } finally { changed.release(); prefix.release(); await page.close(); }
  });

  await run("catalogue revision: unstable prefixes retry finitely and leave the original offset usable", async () => {
    const page = await newPage();
    const prior = data(80, 0, { catalogueRevision: "old" });
    const head = data(80, 0, { catalogueRevision: "new", offset: 0 });
    const tail = data(3, 80, { catalogueRevision: "new", offset: 80, hasMore: false });
    const changed = hold(matches("tracks", 80), tail);
    const turns = Array.from({ length: 3 }, () => [hold(matches("tracks", 0), head),
      hold(matches("tracks", 80), { ...tail, catalogueRevision: "other" })]);
    const retry = hold(matches("tracks", 80), tail);
    const successfulHead = hold(matches("tracks", 0), head);
    const successfulTail = hold(matches("tracks", 80), tail);
    try {
      await page.evaluate(body => __musicListFixture.seed(body), prior);
      const originalRow = await trackRows(page).first().elementHandle();
      const trackReads = () => requests.filter(request => request.startsWith("/api/music/tracks?")).length;
      const requestCount = trackReads();
      await begin(page); await requested(changed); changed.release();
      for (const [left, right] of turns) {
        await requested(left); left.release(); await requested(right); right.release();
      }
      assert.equal(await page.evaluate(() => __loadTask), "音乐目录仍在更新，请重试");
      assert.equal(trackReads() - requestCount, 7);
      assert.equal(await originalRow.evaluate(row => row.isConnected), true);
      assert.equal(await trackRows(page).count(), 80);
      const more = page.locator(".music-mobile-load-more");
      assert.equal(await more.textContent(), "加载失败，点击重试");
      await more.click(); await requested(retry); retry.release();
      await requested(successfulHead); successfulHead.release();
      await requested(successfulTail); successfulTail.release();
      await trackRows(page).nth(82).waitFor();
      assert.equal(await trackRows(page).count(), 83);
    } finally { for (const gate of [changed, ...turns.flat(), retry, successfulHead, successfulTail]) gate.release(); await page.close(); }
  });

  await run("catalogue revision: an unstamped prefix page cannot replace the accepted list", async () => {
    const page = await newPage();
    const tail = data(3, 80, { catalogueRevision: "new", hasMore: false });
    const changed = hold(matches("tracks", 80), tail);
    const head = hold(matches("tracks", 0), data(80, 0, { catalogueRevision: "new" }));
    const unstamped = hold(matches("tracks", 80), data(3, 80, { hasMore: false }));
    try {
      await page.evaluate(body => __musicListFixture.seed(body), data(80, 0, { catalogueRevision: "old" }));
      await begin(page); await requested(changed); changed.release();
      await requested(head); head.release(); await requested(unstamped); unstamped.release();
      assert.equal(await page.evaluate(() => __loadTask), "无法确认音乐目录版本，请重试");
      assert.equal(await trackRows(page).count(), 80);
      assert.equal(await page.locator(".music-mobile-load-more").textContent(), "加载失败，点击重试");
    } finally { changed.release(); head.release(); unstamped.release(); await page.close(); }
  });

  for (const transition of ["route", "account"]) await run(`catalogue revision: ${transition} retires a pending prefix`, async () => {
    const page = await newPage({ ignoreAbort: true });
    const changed = hold(matches("tracks", 80), data(3, 80, { catalogueRevision: "new", hasMore: false }));
    const head = hold(matches("tracks", 0), data(2, 100, { catalogueRevision: "new", hasMore: false }));
    try {
      await page.evaluate(body => __musicListFixture.seed(body), data(80, 0, { catalogueRevision: "old" }));
      await begin(page); await requested(changed); changed.release(); await requested(head);
      if (transition === "route") await page.evaluate(() => __musicListFixture.route({ mode: "library", dashboard: "0", favorite: "1" }));
      else await page.evaluate(async () => { const { setAccountOwner } = await import("/js/account-owner.js"); setAccountOwner(location.origin, "account:new-owner"); });
      head.release();
      assert.equal(await page.evaluate(() => __loadTask), null);
      assert.equal(await trackRows(page).count(), 80);
      assert.equal(await trackRows(page).first().getAttribute("data-track-id"), "T1");
      assert.equal(await page.evaluate(() => __musicListFixture.state.loadingMore), false);
    } finally { changed.release(); head.release(); await page.close(); }
  });
}

function hold(match, body = null, error = "") {
  let release, requestedResolve;
  const gate = { match, body, error, used: false, promise: new Promise(resolve => { release = resolve; }), requested: new Promise(resolve => { requestedResolve = resolve; }) };
  Object.assign(gate, { release, requestedResolve }); gates.add(gate); return gate;
}
async function requested(gate) { let timer; try { await Promise.race([gate.requested, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("fixture page request missing")), 5000); })]); } finally { clearTimeout(timer); } }
async function seed(page, count) { await page.evaluate(body => __musicListFixture.seed(body), data(count)); }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function bounded(promise, message = "track write fixture stage missing") {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 5000); })]); }
  finally { clearTimeout(timer); }
}
function createTrackWriteFixture() {
  const tracks = new Map(), writes = [], plans = [], reads = [];
  const key = (source, owner, id) => JSON.stringify([source, owner, id]);
  const get = (source, owner, id = "T1") => {
    const identity = key(source, owner, id);
    if (!tracks.has(identity)) tracks.set(identity, track(Number(id.slice(1)), {
      title: `${source === base ? "A" : "B"}-${owner}-歌曲${id}`, artist: `${owner} 合成歌手`,
      album: `${source === base ? "A" : "B"} 合成专辑`, favorite: false, rating: 0, positionMs: 12345
    }));
    return tracks.get(identity);
  };
  const fixture = {
    writes, get, lyrics: null, trackIds: ["T1", "T2"],
    patch(source, owner, patch, id = "T1") { Object.assign(get(source, owner, id), patch); },
    plan(field, { error = "" } = {}) {
      const accepted = deferred(), commit = deferred(), committed = deferred(), response = deferred(), completed = deferred();
      const plan = { field, error, accepted: accepted.promise, committed: committed.promise, completed: completed.promise,
        commit: () => commit.resolve(), respond: () => response.resolve(), release() { commit.resolve(); response.resolve(); } };
      Object.assign(plan, { accept: accepted.resolve, waitCommit: commit.promise, didCommit: committed.resolve,
        waitResponse: response.promise, finish: completed.resolve });
      plans.push(plan); return plan;
    },
    read(match) {
      const accepted = deferred(), response = deferred(), completed = deferred();
      const read = { match, accepted: accepted.promise, completed: completed.promise, release: response.resolve,
        accept: accepted.resolve, waitResponse: response.promise, finish: completed.resolve, used: false };
      reads.push(read); return read;
    },
    release() { for (const plan of plans) plan.release(); for (const read of reads) read.release(); },
    async handle(req, res, url) {
      const action = /^\/api\/music\/tracks\/(T\d+)\/(favorite|rating)$/.exec(url.pathname);
      const detail = /^\/api\/music\/tracks\/(T\d+)$/.exec(url.pathname);
      const list = url.pathname === "/api/music/tracks";
      if (!(action && req.method === "POST") && !(req.method === "GET" && (detail || list))) return false;
      const owner = String(req.headers["x-fanhao-account-owner"] || "guest"), source = url.origin;
      res.setHeader("X-FanHao-Account-Owner", owner);
      res.setHeader("Access-Control-Expose-Headers", "X-FanHao-Account-Owner");
      if (action) {
        let body = ""; for await (const chunk of req) body += chunk;
        const payload = JSON.parse(body), [id, field] = action.slice(1), plan = plans.find(item => !item.used && item.field === field);
        assert(plan, `unplanned synthetic ${field} POST`); plan.used = true;
        const record = { source, owner, id, field, method: req.method, body: payload, accepted: true, committed: false, responded: false, transportClosedEarly: false };
        plan.record = record; writes.push(record);
        res.once("close", () => { if (!record.responded) record.transportClosedEarly = true; });
        plan.accept(record);
        await plan.waitCommit;
        if (!plan.error) {
          get(source, owner, id)[field] = payload[field];
          record.committed = true; record.snapshot = structuredClone(get(source, owner, id));
        }
        plan.didCommit(record);
        await plan.waitResponse;
        record.responded = true;
        json(res, plan.error ? { error: plan.error } : { track: record.snapshot }, plan.error ? 503 : 200);
        plan.finish(record); return true;
      }
      const body = detail ? { track: structuredClone(get(source, owner, detail[1])), lyrics: structuredClone(fixture.lyrics || { lines: [], raw: "" }) }
        : data(fixture.trackIds.length, 0, { tracks: fixture.trackIds.map(id => structuredClone(get(source, owner, id))), total: fixture.trackIds.length, hasMore: false });
      const read = reads.find(item => !item.used && item.match(url, owner));
      if (read) { read.used = true; read.body = body; read.accept({ source, owner, body }); await read.waitResponse; }
      json(res, body); read?.finish(); return true;
    }
  };
  return fixture;
}
async function verifyMusicSearchComposition() {
  const open = async (options = {}) => {
    const page = await newPage(options);
    await page.evaluate(body => __musicListFixture.seed(body, { dashboard: false, mode: "library", query: "", searchOpen: true, searchScope: "songs" }), data(2));
    await page.locator(".music-mobile-search-input").focus();
    return page;
  };
  const searchRequests = start => requests.slice(start).map(value => new URL(value, base))
    .filter(url => ["/api/music/tracks", "/api/music/suggest"].includes(url.pathname) && url.searchParams.get("q"))
    .map(url => ({ path: url.pathname, query: url.searchParams.get("q") }));
  await run("composition: pending debounce and provisional pinyin create no search or suggestion request", async () => {
    const page = await open();
    try {
      const start = requests.length;
      await page.locator(".music-mobile-search-input").fill("pending");
      await page.evaluate(() => {
        const input = document.querySelector(".music-mobile-search-input");
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.value = "zhong";
        input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "zhong", isComposing: true }));
      });
      await page.waitForTimeout(380);
      assert.deepEqual(searchRequests(start), []);
      assert.equal(await page.evaluate(() => __musicListFixture.state.query), "");
      assert.equal(await page.locator(".music-mobile-search-input").inputValue(), "zhong");
      assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("music-mobile-search-input")), true);
    } finally { await page.close(); }
  });
  await run("composition: IME Enter arrows and Escape keep candidate input and history untouched", async () => {
    const page = await open();
    try {
      const result = await page.evaluate(() => {
        const input = document.querySelector(".music-mobile-search-input");
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); input.value = "中文";
        const outcomes = [];
        for (const key of ["Enter", "ArrowDown", "ArrowUp", "Escape"]) {
          const event = new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true, cancelable: true });
          input.dispatchEvent(event); outcomes.push(event.defaultPrevented);
        }
        input.dispatchEvent(new Event("search", { bubbles: true }));
        return { outcomes, history: [...__musicListFixture.state.searchHistory], query: __musicListFixture.state.query, connected: input.isConnected };
      });
      assert.deepEqual(result, { outcomes: [false, false, false, false], history: [], query: "", connected: true });
      // Some engines report keyCode 229 after compositionend without isComposing.
      assert.equal(await page.evaluate(() => {
        __musicListFixture.render();
        const input = document.querySelector(".music-mobile-search-input"); input.value = "候选";
        const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        return event.defaultPrevented || __musicListFixture.state.query !== "";
      }), false);
    } finally { await page.close(); }
  });
  await run("composition: late pre-composition suggestions cannot reopen the candidate menu", async () => {
    const page = await open({ ignoreAbort: true });
    const old = hold(url => url.pathname === "/api/music/suggest" && url.searchParams.get("q") === "Old", { tracks: [], artists: [], albums: [] });
    try {
      await page.locator(".music-mobile-search-input").fill("Old"); await requested(old);
      await page.evaluate(() => {
        const input = document.querySelector(".music-mobile-search-input");
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); input.value = "zhong";
        input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true, data: "zhong" }));
      });
      const response = page.waitForResponse(value => new URL(value.url()).pathname === "/api/music/suggest");
      old.release(); await response; await frames(page);
      assert.deepEqual(await page.evaluate(() => ({ suggestions: __musicListFixture.state.searchSuggestions,
        loading: __musicListFixture.state.searchSuggestionLoading, index: __musicListFixture.state.searchSuggestionIndex,
        query: __musicListFixture.state.query })), { suggestions: [], loading: false, index: -1, query: "" });
      assert.equal(await page.locator(".music-mobile-search-input").inputValue(), "zhong");
    } finally { old.release(); await page.close(); }
  });
  await run("composition: committed characters search once and ordinary Enter still remembers the query", async () => {
    const page = await open();
    try {
      const start = requests.length;
      await page.evaluate(() => {
        const input = document.querySelector(".music-mobile-search-input"); window.__imeInput = input;
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.value = "中文";
        input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "中文" }));
        input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "中文", isComposing: false }));
      });
      await page.waitForFunction(() => __musicListFixture.state.query === "中文" && !__musicListFixture.state.loading);
      assert.equal(searchRequests(start).filter(value => value.path === "/api/music/tracks").length, 1);
      assert.equal(searchRequests(start).every(value => value.query === "中文"), true);
      assert.equal(await page.evaluate(() => __imeInput.isConnected && document.activeElement === __imeInput), true);
      await page.evaluate(() => {
        __musicListFixture.state.searchSuggestions = [];
        __imeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      assert.equal(await page.evaluate(() => __musicListFixture.state.searchHistory[0]), "中文");
    } finally { await page.close(); }
  });
  await run("composition: detached input and deactivated module cannot restart an old composition", async () => {
    for (const retire of ["rerender", "deactivate"]) {
      const page = await open();
      try {
        const start = requests.length;
        await page.evaluate(retire => {
          const input = document.querySelector(".music-mobile-search-input");
          input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); input.value = "旧查询";
          if (retire === "rerender") __musicListFixture.render(); else __musicListFixture.deactivate();
          input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "旧查询" }));
          input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "旧查询" }));
          input.dispatchEvent(new Event("search", { bubbles: true }));
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        }, retire);
        await page.waitForTimeout(380);
        assert.deepEqual(searchRequests(start), []);
        assert.equal(await page.evaluate(() => __musicListFixture.state.query), "");
      } finally { await page.close(); }
    }
  });
}

async function verifyCollectionSearch() {
  const rows = page => page.locator(".music-mobile-collection-results .music-mobile-track");
  const ids = page => rows(page).evaluateAll(items => items.map(item => item.dataset.trackId));
  await run("collection search: IME, local playlist order and narrow touch layout", async () => {
    const library = [track(1), track(2, { title: "Deep Blue" }), track(3)];
    const initial = hold(url => url.pathname === "/api/music/playlists/manual", data(3, 0, { tracks: library, playlist: { id: "manual", name: "收藏歌单", trackCount: 3 }, hasMore: false }));
    const page = await newPage({ width: 320, touch: true, params: { mode: "playlist", playlistId: "manual" }, waitReady: false });
    const search = page.getByRole("searchbox", { name: "搜索当前歌单" });
    try {
      await requested(initial); initial.release(); await page.waitForFunction(() => window.__ready);
      await search.focus();
      await search.evaluate(input => {
        window.__collectionInput = input;
        input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        input.value = "Deep Blue";
        input.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
      });
      assert.deepEqual(await ids(page), ["T1", "T2", "T3"]);
      await search.dispatchEvent("compositionend", { bubbles: true });
      assert.deepEqual(await ids(page), ["T2"]);
      assert.equal(await rows(page).first().getAttribute("data-track-index"), "1");
      assert.equal(await search.evaluate(node => node === __collectionInput && node === document.activeElement
        && node.getBoundingClientRect().right <= innerWidth && node.offsetHeight >= 44), true);
      assert.equal(await page.locator(".music-mobile-collection-search small").textContent(), "匹配 1 / 共 3 首");
      assert.equal(await page.evaluate(() => __fixtureParams.query), "Deep Blue");
      await rows(page).first().press("Enter");
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && __musicListFixture.state.playing);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T2", "T3"]);
      await page.locator(".music-mobile-mini-player").getByRole("button", { name: "下一首", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T3" && __musicListFixture.state.playing);
      assert.equal(requests.filter(url => url === "/api/music/playlists/manual").length, 1);
    } finally { initial.release(); await page.close(); }
  });
  await run("collection search: the count and visible rows share one pass over a large local playlist", async () => {
    const size = 1024, playlistId = "search-budget";
    const tracks = Array.from({ length: size }, (_, index) => track(index + 1, {
      title: `Synthetic search-field title ${index}`, artist: `Synthetic search-field artist ${index}`,
      album: `Synthetic search-field album ${index}`,
      fileName: `Synthetic search-field file ${index}${index === 17 || index === size - 1 ? " probe target" : ""}.mp3`
    }));
    const initial = hold(url => url.pathname === `/api/music/playlists/${playlistId}`, data(size, 0, {
      tracks, playlist: { id: playlistId, name: "合成歌单", trackCount: size }, hasMore: false
    }));
    const page = await newPage({ width: 320, params: { mode: "playlist", playlistId, query: "absent at entry" }, waitReady: false });
    try {
      await requested(initial);
      initial.release();
      await page.waitForFunction(() => window.__ready);
      const search = page.getByRole("searchbox", { name: "搜索当前歌单" });
      const result = await search.evaluate(input => {
        const normalize = String.prototype.normalize;
        let fieldReads = 0;
        String.prototype.normalize = function (...args) {
          if (args[0] === "NFKC" && String(this).startsWith("Synthetic search-field ")) fieldReads++;
          return normalize.apply(this, args);
        };
        const read = () => ({ fieldReads,
          status: document.querySelector(".music-mobile-collection-search small").textContent,
          rows: [...document.querySelectorAll(".music-mobile-collection-results .music-mobile-track")]
            .map(row => [row.dataset.trackId, row.dataset.trackIndex]) });
        try {
          input.focus();
          input.value = "Ｐｒｏｂｅ  Ｔａｒｇｅｔ";
          input.dispatchEvent(new InputEvent("input", { bubbles: true }));
          const typed = read();
          const retained = input === document.activeElement && input.isConnected;
          const { state, render } = __musicListFixture;
          state.data.tracks[17].fileName = "Synthetic search-field file 17.mp3";
          state.data.tracks[52].fileName = "Synthetic search-field file 52 probe target.mp3";
          fieldReads = 0;
          render();
          return { typed, retained, remounted: read() };
        } finally { String.prototype.normalize = normalize; }
      });
      const status = "匹配 2 / 共 1,024 首";
      assert.equal(result.retained, true);
      assert.deepEqual(result.typed, { fieldReads: 4 * size, status, rows: [["T18", "17"], ["T1024", "1023"]] });
      assert.deepEqual(result.remounted, { fieldReads: 4 * size, status, rows: [["T53", "52"], ["T1024", "1023"]] });
      assert.equal(requests.filter(url => url === `/api/music/playlists/${playlistId}`).length, 1);
    } finally { initial.release(); await page.close(); }
  });
  await run("collection search: recent filename deep-link and Back clear without rereading", async () => {
    const initial = hold(url => url.pathname === "/api/music/history", data(2, 0, { tracks: [track(4, { fileName: "P.mp3" }), track(5)], hasMore: false }));
    const page = await newPage({ width: 320, params: { mode: "history", query: "Ｐ．ｍｐ３" }, waitReady: false });
    try {
      await requested(initial); initial.release(); await page.waitForFunction(() => window.__ready);
      assert.equal(await page.getByRole("searchbox", { name: "搜索最近播放" }).inputValue(), "Ｐ．ｍｐ３");
      assert.deepEqual(await ids(page), ["T4"]);
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.deepEqual(await ids(page), ["T4", "T5"]);
      assert.equal(await page.evaluate(() => __fixtureParams.query || ""), "");
      assert.equal(requests.filter(url => url.startsWith("/api/music/history?")).length, 1);
    } finally { initial.release(); await page.close(); }
  });
  await run("collection search: scoped smart pagination rejects retired and invalid replies", async () => {
    const smart = { id: "favorites", name: "收藏歌曲", trackCount: 400 };
    const path = (query, offset = "") => url => url.pathname === "/api/music/tracks" && url.searchParams.get("smart") === "favorites"
      && (url.searchParams.get("q") || "") === query && (url.searchParams.get("offset") || "") === offset;
    const body = (trackIds, hasMore = false, smartPlaylist = smart) => data(trackIds.length, 0, {
      tracks: trackIds.map(id => track(id)), smartPlaylist, total: 3, hasMore
    });
    const initial = hold(path(""), body([1, 2]));
    const old = hold(path("old"), body([90]));
    const current = hold(path("fresh"), body([11, 12], true));
    const next = hold(path("fresh", "2"), body([13]));
    const bad = hold(path("bad"), body([92], false, null));
    const retry = hold(path("bad"), body([14]));
    const cleared = hold(path(""), body([1, 2]));
    const abandoned = hold(path("abandoned"), body([95]));
    const page = await newPage({ width: 320, ignoreAbort: true, params: { mode: "smart", smartId: "favorites" }, waitReady: false });
    const search = page.getByRole("searchbox", { name: "搜索当前歌单" });
    try {
      await requested(initial); initial.release(); await page.waitForFunction(() => window.__ready);
      await search.fill("old"); await search.press("Enter"); await requested(old);
      await search.fill("fresh"); await search.press("Enter"); await requested(current); current.release();
      await page.locator('.music-mobile-collection-results [data-track-id="T11"]').waitFor();
      old.release();
      await page.locator(".music-mobile-collection-results .music-mobile-load-more").click(); await requested(next); next.release();
      await page.locator('.music-mobile-collection-results [data-track-id="T13"]').waitFor();
      assert.deepEqual(await ids(page), ["T11", "T12", "T13"]);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T2"]);
      assert.equal(await search.evaluate(node => node === document.activeElement || document.activeElement?.classList.contains("music-mobile-load-more") || document.activeElement === document.body), true);
      await search.fill("bad"); await search.press("Enter"); await requested(bad); bad.release();
      await page.getByRole("button", { name: "重试搜索" }).click(); await requested(retry); retry.release();
      await page.locator('.music-mobile-collection-results [data-track-id="T14"]').waitFor();
      assert.deepEqual(await ids(page), ["T14"]);
      await page.getByRole("button", { name: "清除", exact: true }).click(); await requested(cleared); cleared.release();
      await page.locator('.music-mobile-collection-results [data-track-id="T2"]').waitFor();
      assert.deepEqual(await ids(page), ["T1", "T2"]);
      assert.equal(await page.evaluate(() => __fixtureParams.query || ""), "");
      await search.fill("abandoned"); await search.press("Enter"); await requested(abandoned);
      await page.evaluate(() => __fixtureRoute({ mode: "library", dashboard: "0" }));
      const late = page.waitForResponse(response => new URL(response.url()).searchParams.get("q") === "abandoned");
      abandoned.release(); await late; await frames(page);
      assert.equal(await page.locator(".music-mobile-collection-search").count(), 0);
      assert.equal(await page.evaluate(() => __musicListFixture.state.data.tracks.some(track => track.id === "T95")), false);
    } finally { for (const gate of [initial, old, current, next, bad, retry, cleared, abandoned]) gate.release(); await page.close(); }
  });
}
async function newPage({ ignoreAbort = false, containment = true, width = 430, waitReady = true, params = null, routeNavigation = false, touch = false, savedPlayback = null } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: touch }); page.on("pageerror", error => errors.push(error.message));
  if (!containment) await page.route("**/styles.css", route => route.fulfill({ contentType: "text/css", body: baselineStyles }));
  await page.addInitScript(({ ignoreAbort }) => {
    window.__shellCalls = []; window.__renderSamples = []; window.__phaseSamples = []; window.__audios = [];
    class AudioDouble extends EventTarget {
      constructor() { super(); this.src = ""; this.paused = true; this.currentTime = 0; this.duration = 180; this.readyState = 4; this.volume = .8; this.playbackRate = 1; __audios.push(this); }
      load() { this.currentTime = 0; this.paused = true; queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata"))); }
      play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute(name) { if (name === "src") this.src = ""; }
      get currentSrc() { return this.src; }
    }
    window.Audio = AudioDouble; window.AudioContext = undefined; window.webkitAudioContext = undefined;
    // Bypass Chromium's in-flight same-URL HTTP cache lock in ignored-abort
    // scenarios, so a newer side request can settle before the old transport.
    const fetchImpl = window.fetch.bind(window); if (ignoreAbort) window.fetch = (url, options = {}) => fetchImpl(url, { ...options, signal: undefined, cache: "no-store" });
    let original = document.createElement.bind(document); window.__created = 0;
    document.createElement = (...args) => { __created++; return original(...args); };
    window.snapshot = () => {
      window.__row = document.querySelector(".music-mobile-list .music-mobile-track"); window.__mini = document.querySelector(".music-mobile-mini-player");
      window.__observerCount = 0; window.__observer = new MutationObserver(records => { __observerCount += records.length; }); __observer.observe(__row, { attributes: true }); __created = 0; __renderSamples.length = 0; __phaseSamples.length = 0;
    };
    window.identities = () => ({ rowConnected: __row.isConnected, miniConnected: __mini.isConnected, observerStillMounted: __row === document.querySelector(".music-mobile-list .music-mobile-track"), observedChanges: __observerCount });
  }, { ignoreAbort });
  if (savedPlayback) await page.addInitScript(({ key, value }) => {
    localStorage.setItem(`fanhao.android.music.${key}`, JSON.stringify({ activeUrl: location.origin, accountOwner: "guest", ...value }));
  }, savedPlayback);
  const url = new URL(`${base}/probe`); if (params) url.searchParams.set("params", JSON.stringify(params));
  if (routeNavigation) url.searchParams.set("routeNavigation", "1");
  await page.goto(url.href, { waitUntil: waitReady ? "load" : "domcontentloaded" });
  await page.waitForFunction(waitReady ? () => Boolean(window.__ready) : () => Boolean(window.__startupTask)); return page;
}
function harness(url) {
  // Use the actual entry/cascade and shell classes: relinking module CSS after
  // home.css would override its 80px row geometry and invalidate layout evidence.
  return `<!doctype html><meta charset=utf-8><link rel=stylesheet href=/styles.css><body class=music-mobile-view><main class=app-shell><section id=contentPanel class=content-panel><div class=section-head><div><p id=viewKicker class=section-label></p><h2 id=viewTitle></h2></div></div><div id=viewMeta class=view-meta></div><div id=viewContent class=content-list aria-live=polite></div></section></main><script type=module>
import{createMusicViews}from'/modules/music/music-views.js';const els=Object.fromEntries(['viewKicker','viewTitle','viewMeta','viewContent'].map(id=>[id,document.getElementById(id)])),noop=()=>{};
window.__fixtureActiveUrl=location.origin;window.__fixtureAlternateUrl=${JSON.stringify(alternateBase)};
const page=createMusicViews({els,getActiveUrl:()=>__fixtureActiveUrl,setActiveBottom:noop,showView:${url.searchParams.get("routeNavigation") === "1" ? '(view,params)=>{if(view!=="music")throw new Error("Unexpected fixture route");window.__fixtureNavigation=window.__fixtureRoute(params);}' : "noop"},replaceViewParams:(_view,params)=>{window.__fixtureParams=params;}});
window.__fixtureView=page;let epoch=0,controller=null;
window.__fixtureRoute=params=>{++epoch;controller?.abort();controller=new AbortController();const owner=epoch,signal=controller.signal,guard=()=>owner===epoch&&!signal.aborted;guard.signal=signal;return page.renderMusicList(params,guard);};
window.__fixtureLeave=()=>{++epoch;controller?.abort();page.deactivate();};
window.__startupTask=__fixtureRoute(${JSON.stringify(JSON.parse(url.searchParams.get("params") || '{"mode":"library","dashboard":"0"}'))});await __startupTask;window.__ready=true;
</script>`;
}

async function frames(page) { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }

function readStoredPlaylistCreationKeys(page) {
  return page.evaluate(() => Object.fromEntries(
    Object.keys(localStorage).filter(key => key.startsWith("fanhao.android.music.playlist-creation."))
      .map(key => [key, localStorage.getItem(key)])));
}

async function verifyPlaylistCreationRecovery() {
  const receiptUrl = /\/api\/music\/playlists\/creation-receipts\/[^/?]+$/u;
  const readStorage = readStoredPlaylistCreationKeys;

  await run("playlist recovery: a lost creation can be found after reload without touching playback", async () => {
    const page = await newPage({ params: { mode: "library" } });
    const creates = [], reads = [];
    const playlist = { id: "recovered-home", name: "断线前的歌单", trackCount: 0 };
    let responseStatus = 404;
    await page.route("**/api/music/playlists", async route => {
      if (route.request().method() !== "POST") return route.continue();
      creates.push(route.request().postDataJSON());
      await route.abort("failed");
    });
    await page.route(receiptUrl, async route => {
      reads.push({ url: route.request().url(), method: route.request().method(), headers: route.request().headers() });
      await route.fulfill({ status: responseStatus, json: responseStatus === 200 ? { playlist } : { error: "没有回执" } });
    });
    const recover = page.getByRole("button", { name: "核对歌单创建回执", exact: true });
    try {
      await page.evaluate(name => { window.prompt = () => name; }, playlist.name);
      await page.getByRole("button", { name: "新建", exact: true }).click();
      await page.waitForFunction(() => /失败|确认|Failed/i.test(document.getElementById("viewMeta").textContent));
      assert.equal(creates.length, 1);
      const { idempotencyKey } = creates[0];
      assert.match(idempotencyKey, /^\d{1,10}(?:-\d{1,10}){3}$/);
      const saved = await readStorage(page);
      assert.deepEqual(Object.values(saved).map(JSON.parse), [[idempotencyKey]], "persist only the original operation key");

      await page.reload();
      await page.waitForFunction(() => window.__ready);
      await recover.waitFor();
      assert.deepEqual(reads, [], "reload does not query the original write without a user action");
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:differentOwner");
        await __fixtureRoute({ mode: "library" });
      });
      assert.equal(await recover.count(), 0);
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "guest");
        window.__fixtureActiveUrl = __fixtureAlternateUrl;
        dispatchEvent(new Event("fanhaoActiveServerChanged"));
        await __fixtureRoute({ mode: "library" });
      });
      assert.equal(await recover.count(), 0);
      assert.deepEqual(await readStorage(page), saved);
      await page.reload();
      await page.waitForFunction(() => window.__ready);
      await recover.click();
      await page.getByText(/待核对|尚未确认/).filter({ hasText: /稍后|重试/ }).waitFor();
      assert.deepEqual(await readStorage(page), saved, "404 leaves a creation key available");

      await page.evaluate(() => __fixtureRoute({ mode: "library", dashboard: "0" }));
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
      await page.evaluate(() => {
        const fixture = __musicListFixture;
        fixture.audio().currentTime = 42;
        window.__beforeRecovery = { audio: fixture.audio(), queue: fixture.state.queue,
          shell: document.querySelector(".music-mobile-shell"), mode: fixture.state.mode };
      });
      responseStatus = 200;
      await recover.click();
      await page.getByText(`已查回「${playlist.name}」。`, { exact: true }).waitFor();
      assert.deepEqual(await readStorage(page), {});
      assert.equal(creates.length, 1, "recovering a playlist never replays its creation");
      assert.equal(reads.length, 2);
      assert(reads.every(read => read.method === "GET" && read.url === `${base}/api/music/playlists/creation-receipts/${idempotencyKey}`
        && read.headers["x-fanhao-account-owner"] === "guest"));
      assert.deepEqual(await page.evaluate(id => {
        const fixture = __musicListFixture, earlier = __beforeRecovery;
        return [fixture.audio() === earlier.audio, fixture.state.queue === earlier.queue,
          document.querySelector(".music-mobile-shell") === earlier.shell, fixture.state.mode === earlier.mode,
          fixture.audio().currentTime, fixture.audio().paused, fixture.state.playlists.some(item => item.id === id)];
      }, playlist.id), [true, true, true, true, 42, false, true]);
    } finally { await page.close(); }
  });

  await run("playlist recovery: a replaced view ignores a late read and can later retire deleted receipts", async () => {
    const page = await newPage({ ignoreAbort: true });
    const creates = [], reads = [];
    const playlist = { id: "retired-queue-save", name: "退出前的队列", trackCount: 80 };
    let releaseQueueSave, markQueueSaveRequested, releaseLateRead, markLateReadRequested;
    const queueSave = new Promise(resolve => { releaseQueueSave = resolve; });
    const queueSaveRequested = new Promise(resolve => { markQueueSaveRequested = resolve; });
    const lateRead = new Promise(resolve => { releaseLateRead = resolve; });
    const lateReadRequested = new Promise(resolve => { markLateReadRequested = resolve; });
    let deleted = false;
    await page.route("**/api/music/playlists", async route => {
      if (route.request().method() !== "POST") return route.continue();
      const body = route.request().postDataJSON();
      creates.push(body);
      if (body.description !== "从播放队列保存") return route.abort("failed");
      markQueueSaveRequested();
      await queueSave;
      await route.fulfill({ status: 200, json: { playlist } });
    });
    await page.route(receiptUrl, async route => {
      const key = new URL(route.request().url()).pathname.split("/").at(-1);
      reads.push(key);
      if (deleted) {
        await route.fulfill({ status: 410, json: { error: "原歌单已删除" } });
        return;
      }
      if (key === creates[1].idempotencyKey) {
        markLateReadRequested();
        await lateRead;
      }
      await route.fulfill({ status: 200, json: { playlist } });
    });
    const recover = page.getByRole("button", { name: "核对歌单创建回执", exact: true });
    try {
      await page.evaluate(name => { window.prompt = () => name; }, playlist.name);
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1");
      await page.locator(".music-mobile-mini-queue").click();
      await page.getByRole("button", { name: "存为歌单", exact: true }).click();
      await requested({ requested: queueSaveRequested });
      assert.equal(creates[0].trackIds[0], "T1");
      assert.deepEqual(Object.values(await readStorage(page)).map(JSON.parse), [[creates[0].idempotencyKey]]);
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      await page.evaluate(() => __fixtureRoute({ mode: "library" }));
      await recover.waitFor();
      const oldSave = page.waitForResponse(response => response.url().endsWith("/api/music/playlists") && response.request().method() === "POST");
      releaseQueueSave();
      await (await oldSave).finished();
      await frames(page);
      assert.equal(await page.evaluate(id => __musicListFixture.state.playlists.some(item => item.id === id), playlist.id), false);
      assert.deepEqual(Object.values(await readStorage(page)).map(JSON.parse), [[creates[0].idempotencyKey]], "a late success is still pending if never presented");

      await page.evaluate(() => { window.prompt = () => "等待删除的歌单"; });
      await page.getByRole("button", { name: "新建", exact: true }).click();
      await page.waitForFunction(() => /失败|确认|Failed/i.test(document.getElementById("viewMeta").textContent));
      const keys = creates.map(body => body.idempotencyKey);
      assert.equal(keys.length, 2);
      await recover.click();
      await requested({ requested: lateReadRequested });
      await page.evaluate(() => __fixtureRoute({ mode: "library", dashboard: "0" }));
      const oldRead = page.waitForResponse(response => response.url().endsWith(`/creation-receipts/${keys[1]}`));
      releaseLateRead();
      await (await oldRead).finished();
      await frames(page);
      assert.deepEqual(Object.values(await readStorage(page)).map(JSON.parse), [keys], "a retired read keeps every receipt pending");
      assert.equal(await page.evaluate(id => __musicListFixture.state.playlists.some(item => item.id === id), playlist.id), false);
      assert.equal(await page.getByText(/已查回/).count(), 0);
      assert.equal(await recover.isEnabled(), true);

      deleted = true;
      await recover.click();
      await page.getByText("有 2 份原歌单已删除。", { exact: true }).waitFor();
      assert.deepEqual(await readStorage(page), {});
      assert.deepEqual(reads, [...keys, ...keys]);
      assert.equal(creates.length, 2);
    } finally {
      releaseQueueSave();
      releaseLateRead();
      await page.close();
    }
  });
}

async function verifyMusicQueuePagination() {
  for (const action of ["下一首播放", "加入队列", "上移", "移出队列", "清空其他歌曲"]) await run(`queue pagination: preserves ${action} when a page arrives`, async () => {
    const page = await newPage({ width: 390 });
    const nextPage = offset => url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === String(offset);
    const heldPage = hold(nextPage(80), data(2, 80));
    const laterPage = hold(nextPage(82), data(1, 82, { hasMore: false }));
    try {
      await page.evaluate(() => { __musicListFixture.state.gapless = false; __musicListFixture.state.crossfadeSeconds = 0; });
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
      const more = page.locator(".music-mobile-load-more");
      await more.click(); await requested(heldPage);
      if (action === "下一首播放" || action === "加入队列") {
        await page.getByRole("button", { name: "更多操作：Synthetic Track 3", exact: true }).click();
        await page.locator(".music-mobile-track-actions-sheet").getByRole("button", { name: action, exact: true }).click();
      } else {
        await page.locator(".music-mobile-mini-player").getByRole("button", { name: "播放队列", exact: true }).click();
        const queue = page.getByRole("dialog", { name: "播放队列", exact: true });
        await queue.getByRole("button", { name: "整理队列", exact: true }).click();
        if (action === "清空其他歌曲") {
          page.once("dialog", dialog => dialog.accept());
          await queue.getByRole("button", { name: action, exact: true }).click();
        } else await queue.locator('[data-track-id="T3"]').getByRole("button", { name: action, exact: true }).click();
        await queue.getByRole("button", { name: "关闭队列", exact: true }).click();
        await page.getByRole("button", { name: "返回列表", exact: true }).click();
      }
      const edited = await page.evaluate(() => {
        window.__editedQueueAudio = __musicListFixture.audio();
        __editedQueueAudio.currentTime = 39.5;
        return __musicListFixture.state.queue.map(track => track.id);
      });
      if (action === "清空其他歌曲") assert.deepEqual(edited, ["T1"]);
      else if (action === "移出队列") assert.equal(edited.includes("T3"), false);
      else assert.equal(edited[action === "加入队列" ? 79 : 1], "T3");
      for (const [response, rows] of [[heldPage, 82], [laterPage, 83]]) {
        response.release();
        await page.waitForFunction(count => __musicListFixture.state.data.rawLoaded === count && !__musicListFixture.state.loadingMore, rows);
        assert.equal(await page.locator(".music-mobile-list .music-mobile-track").count(), rows);
        assert.deepEqual(await page.evaluate(() => {
          const { state } = __musicListFixture, audio = __musicListFixture.audio();
          return { queue: state.queue.map(track => track.id), current: state.current?.id,
            sameAudio: audio === __editedQueueAudio, time: audio.currentTime, paused: audio.paused };
        }), { queue: edited, current: "T1", sameAudio: true, time: 39.5, paused: false },
        "catalogue pages must preserve the edited playback queue and current audio");
        if (response === heldPage) { await more.click(); await requested(laterPage); }
      }
      if (action === "下一首播放") {
        await page.locator(".music-mobile-mini-player").getByRole("button", { name: "下一首", exact: true }).click();
        await page.waitForFunction(() => __musicListFixture.state.current?.id === "T3" && !__musicListFixture.audio().paused);
      } else if (action === "加入队列") {
        const replacement = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("genre") === "Synthetic genre",
          data(2, 300, { hasMore: false }));
        try {
          await page.evaluate(() => { window.__queueEditRoute = __fixtureRoute({ mode: "library", dashboard: "0", genre: "Synthetic genre" }); });
          await requested(replacement); replacement.release(); await page.evaluate(() => __queueEditRoute);
          assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T301", "T302"],
            "a different list still establishes its original preview queue");
        } finally { replacement.release(); }
      }
    } finally { heldPage.release(); laterPage.release(); await page.close(); }
  });
}

async function verifyMusicBatchQueue() {
  await run("batch queue: an incomplete page remains retryable with selected tracks and focus intact", async () => {
    const page = await newPage();
    const matches = url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === "80";
    const incomplete = hold(matches, { total: 81, hasMore: false });
    const retry = hold(matches, data(2, 80, {
      tracks: [track(2, { title: "Updated Track 2" }), track(81)], total: 81, hasMore: false
    }));
    const more = page.locator(".music-mobile-load-more");
    const second = page.getByRole("checkbox", { name: "选择 Synthetic Track 2", exact: true });
    try {
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 8", exact: true }).check();
      await second.check();
      await more.click();
      await requested(incomplete); incomplete.release();
      await page.waitForFunction(() => !__musicListFixture.state.loadingMore);
      assert.deepEqual(await page.evaluate(() => {
        const { state } = __musicListFixture;
        return { offset: state.data.rawLoaded, hasMore: state.hasMore, failed: state.loadingMoreFailed };
      }), { offset: 80, hasMore: true, failed: true }, "an incomplete result must not exhaust the list");
      assert.equal(await second.isChecked(), true);
      assert.equal(await more.textContent(), "加载失败，点击重试");

      await more.click();
      await requested(retry);
      await second.focus();
      retry.release();
      const updated = page.getByRole("checkbox", { name: "选择 Updated Track 2", exact: true });
      await updated.waitFor();
      assert.equal(await updated.isChecked(), true);
      assert.equal(await updated.evaluate(node => node === document.activeElement), true);
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 81", exact: true }).check();
      await page.getByRole("button", { name: "加入队列", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T2", "T8", "T81"]);
    } finally { incomplete.release(); retry.release(); await page.close(); }
  });
  await run("batch queue: idle selections survive pagination and compose across lists", async () => {
    const page = await newPage({ width: 320 });
    const more = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === "80", data(2, 80, { hasMore: false }));
    const next = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === "next", {
      ...data(1, 200), tracks: [track(81), track(201)], hasMore: false
    });
    const genre = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("genre") === "Synthetic genre", data(2, 300, { hasMore: false }));
    try {
      await page.evaluate(() => { window.__oldBatchRow = document.querySelector('[data-track-id="T1"]'); });
      await page.getByRole("button", { name: "多选歌曲", exact: true }).press("Enter");
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).press("Space");
      await page.locator('[data-track-id="T1"] .music-mobile-track-text').click();
      assert.equal(await page.evaluate(() => __oldBatchRow.isConnected), true);
      await page.getByRole("button", { name: /加载更多/ }).click();
      await requested(more); more.release();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 81", exact: true }).check();
      const toolbar = await page.locator(".music-mobile-batch-queue").evaluate(node => ({
        scroll: window.scrollY, top: node.getBoundingClientRect().top
      }));
      assert(toolbar.scroll > 1000 && toolbar.top >= -1 && toolbar.top < 100, "selection controls stay visible after scrolling a narrow list");
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).isChecked(), true);
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).isChecked(), true);
      assert.match(await page.locator(".music-mobile-batch-status").innerText(), /已选 3 \/ 82 首/);
      await page.getByRole("button", { name: "加入队列", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T3", "T81"]);
      assert.equal(await page.evaluate(() => __musicListFixture.audio().src), "");
      await page.evaluate(() => { window.__nextBatchList = __fixtureRoute({ mode: "library", query: "next", searchScope: "songs" }); });
      await requested(next); next.release();
      await page.evaluate(() => __nextBatchList);
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("button", { name: "全选已加载", exact: true }).click();
      await page.getByRole("button", { name: "加入队列", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T3", "T81", "T201"]);
      assert.match(await page.locator(".music-mobile-batch-status").innerText(), /已加入 1 首，1 首已在队列/);
      assert.deepEqual(await page.evaluate(() => [__musicListFixture.state.current, __musicListFixture.audio().src]), [null, ""]);
      await page.evaluate(() => { window.__genreBatchList = __fixtureRoute({ mode: "library", dashboard: "0", genre: "Synthetic genre" }); });
      await requested(genre); genre.release();
      await page.evaluate(() => __genreBatchList);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T3", "T81", "T201"]);
      await page.locator(".music-mobile-mini-player").getByRole("button", { name: "播放", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
    } finally { more.release(); next.release(); genre.release(); await page.close(); }
  });
  await run("batch queue: active audio stays mounted and keeps its position", async () => {
    const page = await newPage({ width: 390 });
    const search = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === "playing", {
      ...data(1, 200), tracks: [track(1), track(201)], hasMore: false
    });
    try {
      await page.evaluate(() => { __musicListFixture.state.gapless = false; __musicListFixture.state.crossfadeSeconds = 0; });
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
      await page.evaluate(() => {
        const audio = __musicListFixture.audio(); audio.currentTime = 37;
        window.__batchAudio = { audio, src: audio.src };
        window.__playingBatchList = __fixtureRoute({ mode: "library", query: "playing", searchScope: "songs" });
      });
      await requested(search); search.release();
      await page.evaluate(() => __playingBatchList);
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("button", { name: "全选已加载", exact: true }).click();
      await page.getByRole("button", { name: "加入队列", exact: true }).click();
      const result = await page.evaluate(() => {
        const { state } = __musicListFixture, audio = __musicListFixture.audio();
        return { id: state.current?.id, first: state.queue[0]?.id, last: state.queue.at(-1)?.id, count: state.queue.length,
          sameAudio: audio === __batchAudio.audio && audio.src === __batchAudio.src, time: audio.currentTime, playing: !audio.paused };
      });
      assert.deepEqual(result, { id: "T1", first: "T1", last: "T201", count: 81, sameAudio: true, time: 37, playing: true });
    } finally { search.release(); await page.close(); }
  });
  await run("batch queue: Back cancels selection and a retired account cannot apply it", async () => {
    const page = await newPage();
    try {
      const start = page.getByRole("button", { name: "多选歌曲", exact: true });
      await start.click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).check();
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).count(), 0);
      assert.equal(await start.evaluate(node => node === document.activeElement), true);
      await start.click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 2", exact: true }).check();
      const result = await page.evaluate(async () => {
        const before = __musicListFixture.state.queue;
        const add = document.querySelector('[data-music-batch-action="add"]');
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:batchOther");
        add.click();
        return { same: before === __musicListFixture.state.queue, count: __musicListFixture.state.queue.length, current: __musicListFixture.state.current };
      });
      assert.deepEqual(result, { same: true, count: 80, current: null });
    } finally { await page.close(); }
  });
  for (const discard of ["Back", "Cancel"]) await run(`batch queue: a dismissed playlist form retains its in-flight write through ${discard}`, async () => {
    const page = await newPage();
    const create = (url, method) => method === "POST" && url.pathname === "/api/music/playlists";
    const first = hold(create, { playlist: { id: "first", name: "保留保存", trackCount: 1 } });
    const duplicate = hold(create, { playlist: { id: "duplicate", name: "保留保存", trackCount: 1 } });
    const posts = [];
    page.on("request", request => {
      if (create(new URL(request.url()), request.method())) posts.push(request.postDataJSON());
    });
    const start = page.getByRole("button", { name: "多选歌曲", exact: true });
    const checkbox = page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true });
    const dialog = page.getByRole("dialog", { name: "新建歌单", exact: true });
    const cancel = page.locator('[data-music-batch-action="cancel"]');
    const submit = async () => {
      await start.click();
      await checkbox.check();
      await page.getByRole("button", { name: "新建歌单", exact: true }).click();
      await dialog.getByRole("textbox", { name: "歌单名称" }).fill("保留保存");
      await dialog.getByRole("button", { name: "保存 1 首歌曲" }).click();
    };
    try {
      await submit();
      await requested(first);
      await dialog.getByRole("button", { name: "关闭新建歌单", exact: true }).click();
      assert.equal(await dialog.count(), 0);
      if (discard === "Back") assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      else await cancel.evaluate(button => button.click());

      if (await start.isVisible()) {
        await submit();
        await requested(duplicate);
      }
      assert.equal(posts.length, 1, "dismissal cannot make the same save available again before its receipt");
      const { idempotencyKey, ...input } = posts[0];
      assert.match(idempotencyKey, /^\d{1,10}(?:-\d{1,10}){3}$/);
      assert.deepEqual(input, { name: "保留保存", trackIds: ["T1"] });
      assert.deepEqual(Object.values(await readStoredPlaylistCreationKeys(page)).map(JSON.parse), [[idempotencyKey]]);
      assert.equal(await checkbox.isChecked(), true);
      assert.equal(await cancel.isDisabled(), true);
      first.release();
      await page.getByText("已创建「保留保存」 · 1 首", { exact: true }).waitFor();
      assert.deepEqual(await readStoredPlaylistCreationKeys(page), {});
      assert.equal(await start.isVisible(), true);
    } finally {
      for (const gate of [first, duplicate]) { gate.release(); gates.delete(gate); }
      await page.close();
    }
  });
  await run("batch queue: create a playlist from cross-page selection without taking over playback", async () => {
    const page = await newPage({ width: 320, routeNavigation: true });
    const more = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === "80", data(2, 80, { hasMore: false }));
    const create = (url, method) => method === "POST" && url.pathname === "/api/music/playlists";
    const failure = hold(create, null, "Synthetic playlist temporarily unavailable");
    const playlist = { id: "batch-created", name: "跨页歌单", trackCount: 1 };
    const success = hold(create, { playlist, tracks: [track(3)] });
    const detail = hold(url => url.pathname === "/api/music/playlists/batch-created", { ...data(1), playlist, tracks: [track(3)], total: 1, hasMore: false });
    const posts = [];
    page.on("request", request => { if (create(new URL(request.url()), request.method())) posts.push(request.postDataJSON()); });
    const action = page.getByRole("button", { name: "新建歌单", exact: true });
    const dialog = page.getByRole("dialog", { name: "新建歌单", exact: true });
    const name = dialog.getByRole("textbox", { name: "歌单名称" });
    try {
      await page.evaluate(() => { __musicListFixture.state.gapless = false; __musicListFixture.state.crossfadeSeconds = 0; });
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      assert.equal(await action.isDisabled(), true);
      await page.getByRole("button", { name: /加载更多/ }).click();
      await requested(more); more.release();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 81", exact: true }).check();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).check();
      await page.evaluate(() => {
        const { state } = __musicListFixture, audio = __musicListFixture.audio();
        audio.currentTime = 37;
        window.__beforePlaylist = { queue: state.queue, current: state.current, audio, src: audio.src };
      });
      await action.click();
      await name.fill("  跨页歌单  ");
      assert.equal(await name.evaluate(input => input === document.activeElement && input.getBoundingClientRect().right <= innerWidth), true);
      await dialog.getByRole("button", { name: "保存 2 首歌曲" }).click();
      await requested(failure);
      const { idempotencyKey, ...input } = failure.input;
      assert.match(idempotencyKey, /^\d{1,10}(?:-\d{1,10}){3}$/);
      assert.deepEqual(input, { name: "跨页歌单", trackIds: ["T3", "T81"] });
      failure.release();
      await dialog.getByText(failure.error, { exact: true }).waitFor();
      assert.equal(await name.inputValue(), "  跨页歌单  ");
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 81", exact: true }).isChecked(), true);
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await dialog.count(), 0);
      assert.equal(await action.evaluate(button => button === document.activeElement), true);
      await action.click();
      assert.equal(await name.inputValue(), "  跨页歌单  ");
      await dialog.locator("form").evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
      await requested(success);
      assert.deepEqual(success.input, failure.input);
      assert.deepEqual(posts, [failure.input, failure.input]);
      success.release();
      await page.getByText("已创建「跨页歌单」 · 1 首，1 首未加入", { exact: true }).waitFor();
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.getByRole("button", { name: "多选歌曲", exact: true }).evaluate(button => button === document.activeElement), true);
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).count(), 0);
      assert.deepEqual(await page.evaluate(() => {
        const { state } = __musicListFixture, audio = __musicListFixture.audio();
        return [state.queue === __beforePlaylist.queue, state.current === __beforePlaylist.current,
          audio === __beforePlaylist.audio, audio.src === __beforePlaylist.src, audio.currentTime, audio.paused, state.mode];
      }), [true, true, true, true, 37, false, "library"]);
      await page.getByRole("button", { name: "查看歌单", exact: true }).click();
      await requested(detail); detail.release();
      await page.waitForFunction(() => __musicListFixture.state.playlistId === "batch-created" && __musicListFixture.state.data?.playlist?.id === "batch-created");
      assert.equal(await page.locator('.music-mobile-list [data-track-id="T3"]').count(), 1);
    } finally { more.release(); failure.release(); success.release(); detail.release(); await page.close(); }
  });
  await run("batch queue: late playlist creation cannot publish after account and route change", async () => {
    const page = await newPage({ ignoreAbort: true });
    const late = hold((url, method) => method === "POST" && url.pathname === "/api/music/playlists",
      { playlist: { id: "old-batch", name: "旧歌单", trackCount: 1 } });
    try {
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).check();
      await page.getByRole("button", { name: "新建歌单", exact: true }).click();
      await page.getByRole("button", { name: "保存 1 首歌曲" }).click();
      await requested(late);
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:newBatchOwner");
      });
      assert.equal(await page.getByRole("dialog", { name: "新建歌单" }).count(), 0);
      await page.evaluate(() => __fixtureRoute({ mode: "library", query: "newer", searchScope: "songs" }));
      const completed = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/music/playlists");
      late.release();
      await (await completed).finished();
      await frames(page);
      assert.equal(await page.getByRole("dialog", { name: "新建歌单" }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "查看歌单", exact: true }).count(), 0);
      assert.equal(await page.getByText(/已创建「旧歌单」/).count(), 0);
      assert.equal(await page.evaluate(() => __musicListFixture.state.query), "newer");
    } finally { late.release(); await page.close(); }
  });
  await run("batch queue: add cross-page tracks to a searchable existing playlist and keep playing", async () => {
    const page = await newPage({ width: 320, touch: true, routeNavigation: true });
    const list = (url, method) => method === "GET" && url.pathname === "/api/music/playlists";
    const write = (url, method) => method === "POST" && url.pathname === "/api/music/playlists/saved-mixes/tracks";
    const target = { id: "saved-mixes", name: "Saved Mixes 现场歌单", trackCount: 14 };
    const more = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("offset") === "80", data(2, 80, { hasMore: false }));
    const listFailure = hold(list, null, "Synthetic playlist catalogue unavailable");
    const choices = hold(list, { playlists: [{ id: "other-list", name: "其他歌单", trackCount: 5 }, target] });
    const failure = hold(write, null, "Synthetic add failed");
    const success = hold(write, { ok: true, addedCount: 1, alreadyPresentCount: 1, unavailableCount: 1 });
    const detail = hold(url => url.pathname === "/api/music/playlists/saved-mixes", data(1, 0, {
      playlist: { ...target, trackCount: 15 }, tracks: [track(81)], total: 1, hasMore: false
    }));
    const posts = [];
    page.on("request", request => {
      if (write(new URL(request.url()), request.method())) posts.push({
        body: request.postDataJSON(), account: request.headers()["x-fanhao-account-owner"]
      });
    });
    const action = page.getByRole("button", { name: "添加到歌单", exact: true });
    const dialog = page.getByRole("dialog", { name: "添加到歌单", exact: true });
    const search = dialog.getByRole("searchbox", { name: "搜索歌单" });
    const choice = dialog.getByRole("button", { name: /Saved Mixes 现场歌单.*14 首/ });
    try {
      await page.evaluate(() => { __musicListFixture.state.gapless = false; __musicListFixture.state.crossfadeSeconds = 0; });
      await page.getByRole("button", { name: "播放 Synthetic Track 1", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.audio().paused);
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      assert.equal(await action.isDisabled(), true);
      await page.getByRole("button", { name: /加载更多/ }).click();
      await requested(more); more.release();
      for (const trackId of [81, 7, 3]) await page.getByRole("checkbox", { name: `选择 Synthetic Track ${trackId}`, exact: true }).check();
      await page.evaluate(() => {
        const { state } = __musicListFixture, audio = __musicListFixture.audio();
        audio.currentTime = 39;
        window.__beforeExistingPlaylist = { queue: state.queue, current: state.current, audio, src: audio.src };
      });
      await action.click();
      await requested(listFailure); listFailure.release();
      await dialog.getByText(listFailure.error, { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "重试读取歌单" }).click();
      await requested(choices); choices.release();
      await search.fill("未匹配");
      await dialog.getByText("没有匹配的歌单", { exact: true }).waitFor();
      await search.fill("  sAVed  ");
      assert.equal(await dialog.getByRole("button", { name: /其他歌单/ }).count(), 0);
      assert.equal(await choice.evaluate(node => node.getBoundingClientRect().right <= innerWidth), true);
      const close = dialog.getByRole("button", { name: "关闭添加到歌单", exact: true });
      await choice.press("Tab");
      assert.equal(await close.evaluate(node => node === document.activeElement), true);
      await close.press("Shift+Tab");
      assert.equal(await choice.evaluate(node => node === document.activeElement), true);
      await choice.click();
      await requested(failure);
      assert.equal(failure.url, "/api/music/playlists/saved-mixes/tracks?return=receipt");
      assert.deepEqual(failure.input, { trackIds: ["T3", "T7", "T81"] });
      failure.release();
      await dialog.getByText(failure.error, { exact: true }).waitFor();
      assert.equal(await search.inputValue(), "  sAVed  ");
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 81", exact: true }).isChecked(), true);
      await choice.evaluate(node => { node.click(); node.click(); });
      await requested(success);
      assert.deepEqual(posts, [
        { body: failure.input, account: "guest" }, { body: failure.input, account: "guest" }
      ]);
      success.release();
      await page.getByText("「Saved Mixes 现场歌单」新增 1 首，1 首已在歌单，1 首不可用", { exact: true }).waitFor();
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.getByRole("button", { name: "多选歌曲", exact: true }).evaluate(node => node === document.activeElement), true);
      assert.deepEqual(await page.evaluate(() => {
        const { state } = __musicListFixture, audio = __musicListFixture.audio();
        const before = __beforeExistingPlaylist;
        return [state.queue === before.queue, state.current === before.current, audio === before.audio,
          audio.src === before.src, audio.currentTime, audio.paused, state.mode];
      }), [true, true, true, true, 39, false, "library"]);
      await page.getByRole("button", { name: "查看歌单", exact: true }).click();
      await requested(detail); detail.release();
      await page.waitForFunction(() => __musicListFixture.state.data?.playlist?.id === "saved-mixes");
    } finally { for (const gate of [more, listFailure, choices, failure, success, detail]) gate.release(); await page.close(); }
  });
  await run("batch queue: empty existing playlist picker can return or create without losing the selection", async () => {
    const page = await newPage();
    const action = page.getByRole("button", { name: "添加到歌单", exact: true });
    const dialog = page.getByRole("dialog", { name: "添加到歌单", exact: true });
    try {
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).check();
      await action.click();
      await dialog.getByText("还没有歌单", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await dialog.count(), 0);
      assert.equal(await action.evaluate(node => node === document.activeElement), true);
      await action.click();
      await dialog.getByRole("button", { name: "新建歌单", exact: true }).click();
      await page.getByRole("dialog", { name: "新建歌单", exact: true }).getByRole("button", { name: "保存 1 首歌曲" }).waitFor();
      assert.equal(await page.getByRole("checkbox", { name: "选择 Synthetic Track 3", exact: true }).isChecked(), true);
    } finally { await page.close(); }
  });
  await run("batch queue: late existing playlist receipt cannot publish after switching accounts", async () => {
    const page = await newPage({ ignoreAbort: true });
    const choices = hold((url, method) => method === "GET" && url.pathname === "/api/music/playlists",
      { playlists: [{ id: "previous-account", name: "Previous Account Playlist", trackCount: 1 }] });
    const late = hold((url, method) => method === "POST" && url.pathname === "/api/music/playlists/previous-account/tracks",
      { ok: true, addedCount: 1, alreadyPresentCount: 0, unavailableCount: 0 });
    const dialog = page.getByRole("dialog", { name: "添加到歌单", exact: true });
    try {
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).check();
      await page.getByRole("button", { name: "添加到歌单", exact: true }).click();
      await requested(choices); choices.release();
      await dialog.getByRole("button", { name: /Previous Account Playlist/ }).click();
      await requested(late);
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:newBatchPlaylistOwner");
        await __fixtureRoute({ mode: "library", dashboard: "0" });
      });
      assert.equal(await dialog.count(), 0);
      const completed = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/previous-account/tracks"));
      late.release();
      await (await completed).finished();
      await frames(page);
      assert.equal(await page.getByRole("button", { name: "查看歌单", exact: true }).count(), 0);
      assert.equal(await page.getByText(/Previous Account Playlist/).count(), 0);
    } finally { choices.release(); late.release(); await page.close(); }
  });
  await run("batch queue: playlist size limit does not truncate the selected songs", async () => {
    const page = await newPage();
    try {
      await seed(page, 2001);
      await page.getByRole("button", { name: "多选歌曲", exact: true }).click();
      await page.getByRole("button", { name: "全选已加载", exact: true }).click();
      const create = page.getByRole("button", { name: "新建歌单", exact: true });
      assert.equal(await create.isDisabled(), true);
      assert.equal(await page.getByRole("button", { name: "添加到歌单", exact: true }).isDisabled(), true);
      assert.equal(await page.getByRole("button", { name: "加入队列", exact: true }).isEnabled(), true);
      assert.match(await page.locator(".music-mobile-batch-status").innerText(), /每次最多向歌单添加 2,000 首/);
      await page.getByRole("checkbox", { name: "选择 Synthetic Track 1", exact: true }).uncheck();
      assert.equal(await create.isEnabled(), true);
      await create.click();
      await page.getByRole("button", { name: "保存 2,000 首歌曲", exact: true }).waitFor();
    } finally { await page.close(); }
  });
}

async function paintedQueueCounters(page, trackIds) {
  const session = await page.context().newCDPSession(page);
  try {
    // DOMSnapshot layout.text contains the generated counter's laid-out text.
    // getComputedStyle(::before).content merely returns counter(...) syntax.
    const snapshot = await session.send("DOMSnapshot.captureSnapshot", { computedStyles: [], includeDOMRects: true, includePaintOrder: true });
    const document = snapshot.documents[0], nodes = document.nodes, strings = snapshot.strings;
    const attributes = index => new Map(Array.from({ length: (nodes.attributes[index]?.length || 0) / 2 }, (_, pair) =>
      [strings[nodes.attributes[index][pair * 2]], strings[nodes.attributes[index][pair * 2 + 1]]]));
    const result = {};
    for (const id of trackIds) {
      const row = nodes.nodeName.findIndex((_name, index) => attributes(index).get("data-track-id") === id
        && attributes(index).get("class")?.split(/\s/u).includes("music-mobile-queue-item"));
      assert(row >= 0, "the real queue row appears in Chromium's DOM snapshot: " + id);
      const number = nodes.parentIndex.findIndex((parent, index) => parent === row
        && attributes(index).get("class")?.split(/\s/u).includes("music-mobile-queue-index"));
      const before = nodes.parentIndex.findIndex((parent, index) => parent === number && strings[nodes.nodeName[index]] === "::before");
      assert(before >= 0, "the queue number is painted by its actual CSS pseudo element: " + id);
      result[id] = document.layout.nodeIndex.flatMap((node, index) => node === before && document.layout.text[index] >= 0
        ? [strings[document.layout.text[index]]] : []).join("");
    }
    return result;
  } finally { await session.detach(); }
}

async function verifyQueueOrderRendering() {
  const queueRows = ".music-mobile-queue-list > .music-mobile-queue-item";
  const setup = async (count = 300, playlist = false, viewport = { width: 430, height: 900 }) => {
    const page = await newPage({ width: viewport.width });
    await page.setViewportSize(viewport);
    await page.evaluate(({ body, queue, playlist }) => {
      const f = __musicListFixture;
      if (playlist) body.playlist = { id: "queue-fixture", name: "Synthetic queue", trackCount: queue.length };
      f.seed(body, { queue, current: queue[0], playing: true, fullscreen: true, fullPanel: "cover",
        queueOpen: true, queueManageOpen: true, mode: playlist ? "playlist" : "library",
        playlistId: playlist ? "queue-fixture" : "", playlist: body.playlist || null,
        gapless: false, crossfadeSeconds: 0, resumeQueue: false });
      f.audio().paused = false; f.audio().currentTime = 41; f.render();
      window.__queueOrderTasks = [];
    }, { body: data(80, 0, { hasMore: false }), queue: data(count).tracks, playlist });
    if (legacyQueueRemovalTail) {
      // Prepare the old explicit labels outside the observed click. Keep the
      // new row handlers and scope guards; restore only the former tail work.
      await page.addStyleTag({ content: ".music-mobile-queue-index::before { content: none !important; }" });
      await page.evaluate(() => {
        for (const [index, row] of [...document.querySelectorAll(".music-mobile-queue-item")].entries()) {
          row.dataset.trackIndex = String(index);
          const number = row.querySelector(".music-mobile-queue-index");
          if (!number.querySelector(".music-mobile-playing-bars")) number.textContent = String(index + 1).padStart(2, "0");
        }
      });
    }
    await frames(page);
    await page.evaluate(() => {
      const list = document.querySelector(".music-mobile-queue-list");
      list.scrollTop = Math.min(1500, Math.max(0, list.scrollHeight - list.clientHeight - 100));
      window.__queueSaved = { list, full: document.querySelector(".music-mobile-full-player"),
        stage: document.querySelector(".music-mobile-full-stage"), mini: document.querySelector(".music-mobile-mini-player"),
        shell: document.querySelector(".music-mobile-shell"), audio: __musicListFixture.audio(),
        scrollTop: list.scrollTop, current: __musicListFixture.state.current };
      __created = 0; __shellCalls.length = 0;
    });
    return page;
  };
  const identity = page => page.evaluate(() => {
    const saved = __queueSaved, f = __musicListFixture;
    return { shell: saved.shell === document.querySelector(".music-mobile-shell"),
      full: saved.full === document.querySelector(".music-mobile-full-player"),
      stage: saved.stage === document.querySelector(".music-mobile-full-stage"),
      mini: saved.mini === document.querySelector(".music-mobile-mini-player"),
      list: saved.list === document.querySelector(".music-mobile-queue-list"),
      audio: saved.audio === f.audio(), current: saved.current === f.state.current,
      rowsMatchQueue: [...document.querySelector(".music-mobile-queue-list").children].every((row, index) =>
        row.dataset.trackId === f.state.queue[index]?.id),
      time: f.audio().currentTime, paused: f.audio().paused,
      scrollTop: document.querySelector(".music-mobile-queue-list")?.scrollTop,
      created: __created, shellCalls: __shellCalls.length, status: f.state.status };
  });
  const assertPlayer = result => {
    for (const name of ["shell", "full", "stage", "mini", "list", "audio", "current"]) assert.equal(result[name], true, "queue operation retains " + name);
    assert.equal(result.rowsMatchQueue, true, "mounted row identities and positions match the live queue");
    assert.equal(result.time, 41); assert.equal(result.paused, false);
  };
  if (!measureQueueOrder && !measureQueueRemoval && !legacyQueueOrder && !legacyQueueRemoval && !legacyQueueRemovalTail) {
    await run("queue order: search continuation keeps existing matches and reads only the new result page", async () => {
      const page = await setup(1000, false, { width: 320, height: 700 });
      const throttle = await page.context().newCDPSession(page);
      try {
        await throttle.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await page.getByRole("button", { name: "搜索播放队列", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "搜索播放队列", exact: true });
        await dialog.getByRole("searchbox", { name: "搜索队列歌曲" }).fill("Synthetic Artist");
        const before = requests.filter(path => path.startsWith("/api/")).length;
        const summary = await dialog.evaluate(sheet => {
          const list = sheet.querySelector("ul"), more = sheet.querySelector(".music-mobile-queue-search-more");
          const normalize = String.prototype.normalize, samples = [];
          let normalizations = 0, keptRows = true, focusedNewRows = true;
          const initialCreated = window.__created;
          String.prototype.normalize = function (...args) { normalizations++; return normalize.apply(this, args); };
          try {
            // Thirty-one actual clicks take the first 30 rows to 960 of 1,000.
            for (let page = 1; page <= 31; page++) {
              const previous = [...list.children];
              more.focus({ preventScroll: true });
              const start = performance.now();
              more.click();
              samples.push(performance.now() - start);
              keptRows &&= previous.every((row, index) => row === list.children[index]);
              focusedNewRows &&= document.activeElement === list.children[previous.length]?.firstElementChild;
            }
          } finally { String.prototype.normalize = normalize; }
          return { values: [...list.children].map(row => row.firstElementChild.dataset.trackId),
            created: window.__created - initialCreated, keptRows, focusedNewRows, normalizations,
            finalThreeMs: samples.slice(-3).map(value => Number(value.toFixed(2))) };
        });
        const { values, ...performance } = summary;
        assert.deepEqual(values, Array.from({ length: 960 }, (_, index) => `T${index + 1}`));
        assert.equal(performance.focusedNewRows, true, "keyboard continuation focuses the first new result");
        assert.equal(requests.filter(path => path.startsWith("/api/")).length, before, "search continuation makes no API requests");
        console.log(JSON.stringify({ queueSearchPaging: measureQueueSearchPaging ? "diagnostic" : "current", ...performance }));
        if (!measureQueueSearchPaging) {
          assert.equal(performance.keptRows, true, "each added page keeps original result nodes");
          assert.equal(performance.created, 31 * 30 * 5, "each added page constructs only its 30 new results");
          assert.equal(performance.normalizations, 0, "continuation reuses full-queue search matches");
        }
        await page.evaluate(() => { __musicListFixture.state.current = __musicListFixture.state.queue[2]; });
        await dialog.getByRole("button", { name: "显示更多歌曲", exact: true }).click();
        assert.equal(await dialog.getByRole("button", { name: "当前歌曲「Synthetic Track 3」", exact: true }).isDisabled(), true);
        assert.equal(await dialog.getByRole("button", { name: "播放「Synthetic Track 1」", exact: true }).isEnabled(), true);
        await dialog.getByRole("searchbox").evaluate(input => input.dispatchEvent(new CompositionEvent("compositionstart")));
        await page.locator(queueRows).first().getByRole("button", { name: "下移", exact: true }).evaluate(button => button.click());
        assert.equal(await dialog.locator("li").first().getByRole("button", { name: /定位.*Synthetic Track 1/ }).count(), 1);
        await dialog.getByRole("button", { name: "显示更多歌曲", exact: true }).click();
        assert.equal(await dialog.locator("li").count(), 1000);
        assert.equal(await dialog.locator("li").first().getByRole("button", { name: /定位.*Synthetic Track 2.*第 1 首/ }).count(), 1);
        assert.equal(await dialog.getByRole("button", { name: "显示更多歌曲", exact: true }).count(), 0);
      } finally { await throttle.detach(); await page.close(); }
    });
    await run("queue order: repeated queries reuse normalized metadata and include in-place changes", async () => {
      const page = await setup(1000, false, { width: 320, height: 700 });
      const throttle = await page.context().newCDPSession(page);
      try {
        await throttle.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await page.getByRole("button", { name: "搜索播放队列", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "搜索播放队列", exact: true });
        const requestsBefore = requests.filter(path => path.startsWith("/api/")).length;
        const measured = await dialog.evaluate(sheet => {
          const input = sheet.querySelector("input"), list = sheet.querySelector("ul");
          const queue = __musicListFixture.state.queue, normalize = String.prototype.normalize;
          const terms = ["Ｓｙｎｔｈｅｔｉｃ Artist", "Track 9", "Track 99", "Track 997", "Album 20", "track 2", "Synthetic 1000", "missing song"];
          const queries = [...terms, ...terms, ...terms];
          const expected = queries.map(term => {
            const tokens = term.normalize("NFKC").toLocaleLowerCase().split(/\s+/u);
            const matches = queue.filter(track => {
              const text = [track.title, track.fileName, track.artist, track.album].filter(Boolean).join(" ").normalize("NFKC").toLocaleLowerCase();
              return tokens.every(token => text.includes(token));
            });
            return { count: matches.length, ids: matches.slice(0, 30).map(track => track.id) };
          });
          let normalizations = 0;
          const enter = value => {
            input.value = value;
            const start = performance.now();
            input.dispatchEvent(new Event("input", { bubbles: true }));
            return performance.now() - start;
          };
          const observed = () => ({ count: Number(sheet.querySelector('[role="status"]').textContent.replace(/[^0-9]/g, "")),
            ids: [...list.children].map(row => row.firstElementChild.dataset.trackId) });
          String.prototype.normalize = function (...args) { normalizations++; return normalize.apply(this, args); };
          try {
            const coldMs = enter(terms[0]), coldNormalizations = normalizations;
            normalizations = 0;
            const elapsed = [], actual = [];
            for (const query of queries) { elapsed.push(enter(query)); actual.push(observed()); }
            const warmNormalizations = normalizations;
            normalizations = 0;
            const mutated = [];
            for (const [index, field] of ["title", "fileName", "artist", "album"].entries()) {
              const marker = `QueueField${index}`;
              queue[996][field] = marker;
              enter(marker);
              mutated.push(observed());
            }
            return { expected, actual, mutated, coldNormalizations, warmNormalizations, changedNormalizations: normalizations,
              coldMs, elapsed, queries: queries.length };
          } finally { String.prototype.normalize = normalize; }
        });
        assert.deepEqual(measured.actual, measured.expected, "each refinement preserves the count and displayed order");
        assert.deepEqual(measured.mutated, Array.from({ length: 4 }, () => ({ count: 1, ids: ["T997"] })),
          "in-place changes to each searchable field must be visible");
        assert.equal(requests.filter(path => path.startsWith("/api/")).length, requestsBefore);
        console.log(JSON.stringify({ queueSearchRefinements: measured.queries, tracks: 1000,
          coldNormalizations: measured.coldNormalizations, warmNormalizations: measured.warmNormalizations,
          changedNormalizations: measured.changedNormalizations, coldMs: Number(measured.coldMs.toFixed(2)),
          warmMedianMs: Number(median(measured.elapsed).toFixed(2)),
          warmTotalMs: Number(measured.elapsed.reduce((total, elapsed) => total + elapsed, 0).toFixed(2)) }));
        assert.equal(measured.coldNormalizations, 1001);
        if (!measureQueueSearchPaging) {
          assert.equal(measured.warmNormalizations, measured.queries, "refining a query only normalizes the query text");
          assert.equal(measured.changedNormalizations, 8, "changed metadata normalizes only the changed track plus the query");
        }
      } finally { await throttle.detach(); await page.close(); }
    });
  }
  if (queueSearchPagingOnly) return;
  const clickMove = async (page, id = "T31", label = "上移") => page.evaluate(({ id, label }) => {
    const list = document.querySelector(".music-mobile-queue-list"), rows = [...list.children];
    const row = rows.find(node => node.getAttribute("aria-label") === `播放 Synthetic Track ${id.slice(1)}`);
    const button = row.querySelector(`button[aria-label="${label}"]`);
    window.__retiredQueueRow = row; window.__retiredQueueButton = button;
    button.focus({ preventScroll: true }); button.click();
    const next = [...document.querySelector(".music-mobile-queue-list").children];
    return { changed: rows.filter((node, index) => node !== next[index]).length,
      retained: rows.filter(node => node.isConnected).length,
      focusId: document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId,
      focusedAction: document.activeElement.getAttribute("aria-label"),
      beforeScroll: __queueSaved.scrollTop, scrollTop: document.querySelector(".music-mobile-queue-list").scrollTop };
  }, { id, label });
  for (const count of measureQueueRemoval || legacyQueueRemoval || legacyQueueRemovalTail ? [] : [300, 1000]) for (const moves of [1, 10]) await run(`queue order: ${count} tracks ${moves} adjacent moves retain every row and the player`, async () => {
    const page = await setup(count);
    try {
      const deltas = [];
      for (let index = 0; index < moves; index++) deltas.push(await clickMove(page, "T31", index % 2 ? "下移" : "上移"));
      await frames(page);
      const result = await identity(page);
      console.log(JSON.stringify({ queueRendering: legacyQueueOrder ? "legacy" : "current", count, moves, ...result, changedRows: deltas.map(delta => delta.changed) }));
      if (measureQueueOrder) return;
      assert.equal(result.created, 0, `adjacent movement must reuse its rows across ${moves} moves`);
      assertPlayer(result); assert.equal(result.shellCalls, 0);
      for (const delta of deltas) {
        assert.equal(delta.changed, 2, "only the swapped rows change positions");
        assert.equal(delta.retained, count, "every queue row keeps its identity");
        assert.equal(delta.focusId, "T31", "focus follows the moved track's actual action");
        assert.equal(delta.scrollTop, delta.beforeScroll, "an adjacent move retains queue scrolling");
      }
    } finally { await page.close(); }
  });
  if (measureQueueOrder) return;
  await run("queue order: direct position moves a deep track while keeping queue rows, focus and playback", async () => {
    const page = await setup(1000, false, { width: 320, height: 568 });
    const dialog = page.getByRole("dialog", { name: "移动到位置", exact: true });
    const field = dialog.getByRole("textbox", { name: /队列位置/ });
    const target = page.locator(queueRows + '[data-track-id="T997"]');
    const trigger = target.getByRole("button", { name: "移动到位置", exact: true });
    try {
      await trigger.scrollIntoViewIfNeeded();
      const bounds = await trigger.boundingBox();
      assert(bounds.width >= 44 && bounds.height >= 44 && bounds.x + bounds.width <= 320);
      const before = requests.length;
      await page.evaluate(() => { window.__beforePositionRows = [...document.querySelectorAll(".music-mobile-queue-item")]; });
      await trigger.click();
      await dialog.getByText("Synthetic Track 997 · 第 997 首", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await dialog.count(), 0);
      assert.equal(await trigger.evaluate(button => button === document.activeElement), true);

      await trigger.click();
      await dialog.getByRole("button", { name: "移到当前曲后", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.slice(0, 3).map(track => track.id)), ["T1", "T997", "T2"]);
      assert.equal(await trigger.evaluate(button => button === document.activeElement), true);
      assert.equal(await target.evaluate(row => {
        const rect = row.getBoundingClientRect(), area = row.parentElement.getBoundingClientRect();
        return rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
      }), true);

      await trigger.click();
      assert.equal(await dialog.getByRole("button", { name: "移到当前曲后", exact: true }).isDisabled(), true);
      await field.fill("1001");
      await field.press("Enter");
      await dialog.getByText("请输入 1–1,000 之间的整数。", { exact: true }).waitFor();
      assert.equal(await field.getAttribute("aria-invalid"), "true");
      await field.fill("１０００");
      await field.press("Enter");
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.locator(queueRows).last().getAttribute("data-track-id"), "T997");
      assert.equal(await target.getByRole("button", { name: "下移", exact: true }).isDisabled(), true);
      assert.equal(await page.locator(queueRows + '[data-track-id="T1000"]').getByRole("button", { name: "下移", exact: true }).isEnabled(), true);

      await trigger.click();
      await dialog.getByRole("button", { name: "移到队首", exact: true }).click();
      assert.equal(await page.locator(queueRows).first().getAttribute("data-track-id"), "T997");
      assert.equal(await target.getByRole("button", { name: "上移", exact: true }).isDisabled(), true);
      assert.equal(await page.evaluate(() => __beforePositionRows.every(row => row.isConnected)), true);
      await trigger.click();
      await dialog.getByRole("button", { name: "移到当前曲后", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.slice(0, 3).map(track => track.id)), ["T1", "T997", "T2"]);
      assert.equal(requests.length, before, "position moves never open or reload a track");
      const result = await identity(page);
      assertPlayer(result);
      assert.equal(result.shellCalls, 0);
    } finally { await page.close(); }
  });
  await run("queue order: playlist rollback retires a stale position choice and keeps playback", async () => {
    const page = await setup(300, true);
    const dialog = page.getByRole("dialog", { name: "移动到位置", exact: true });
    const target = page.locator(queueRows + '[data-track-id="T2"]');
    const trigger = target.getByRole("button", { name: "移动到位置", exact: true });
    const gate = hold(url => url.pathname === "/api/music/playlists/queue-fixture/tracks/order", null, "synthetic position failure");
    try {
      await trigger.click();
      await dialog.getByRole("button", { name: "移到队尾", exact: true }).click();
      await requested(gate);
      assert.equal(gate.method, "PUT");
      assert.equal(gate.input.trackIds.length, 300);
      assert.deepEqual(gate.input.trackIds.slice(0, 3), ["T1", "T3", "T4"]);
      assert.equal(gate.input.trackIds.at(-1), "T2");

      await trigger.click();
      await dialog.getByText("Synthetic Track 2 · 第 300 首", { exact: true }).waitFor();
      gate.release();
      await page.evaluate(() => Promise.all(__queueOrderTasks));
      assert.equal(await page.locator(queueRows).nth(1).getAttribute("data-track-id"), "T2");
      await dialog.getByRole("button", { name: "移到队首", exact: true }).click();
      await dialog.getByText("队列已变化，请关闭后重新选择位置。", { exact: true }).waitFor();
      const stale = await dialog.getByRole("button", { name: "移到队首", exact: true }).elementHandle();
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:queuePositionFixture");
      });
      await stale.evaluate(button => button.click());
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.locator(queueRows).nth(1).getAttribute("data-track-id"), "T2");
      assertPlayer(await identity(page));
    } finally { gate.release(); await page.close(); }
  });
  await run("queue order: search one thousand tracks, locate the original row and play from results", async () => {
    const page = await setup(1000, false, { width: 320, height: 700 });
    const trigger = page.getByRole("button", { name: "搜索播放队列", exact: true });
    const dialog = page.getByRole("dialog", { name: "搜索播放队列", exact: true });
    const search = dialog.getByRole("searchbox", { name: "搜索队列歌曲" });
    const target = page.locator(queueRows + '[data-track-id="T997"]');
    const detail = hold(url => url.pathname === "/api/music/tracks/T998", { track: track(998), lyrics: [] });
    const detailReads = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (request.method() === "GET" && /^\/api\/music\/tracks\//.test(url.pathname)) detailReads.push(url.pathname);
    });
    try {
      const bounds = await trigger.boundingBox();
      assert(bounds.width >= 44 && bounds.height >= 44 && bounds.x + bounds.width <= 320);
      await trigger.click();
      await dialog.getByText("可搜索队列中的 1,000 首歌曲", { exact: true }).waitFor();
      assert.equal(await search.evaluate(node => node === document.activeElement), true);
      await search.fill("Synthetic Artist");
      await dialog.getByText("匹配 1,000 首", { exact: true }).waitFor();
      assert.equal(await dialog.locator("li").count(), 30);
      await dialog.getByRole("button", { name: "显示更多歌曲", exact: true }).click();
      assert.equal(await dialog.locator("li").count(), 60);
      assert.equal(await dialog.getByRole("button", { name: "当前歌曲「Synthetic Track 1」", exact: true }).isDisabled(), true);
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await dialog.count(), 0);
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true);

      await trigger.click();
      await search.fill("ｓｙｎｔｈｅｔｉｃ album 997");
      const hit = dialog.getByRole("button", { name: /定位.*Synthetic Track 997.*第 997 首/ });
      await hit.waitFor();
      const mountedRow = await target.elementHandle();
      await hit.click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await mountedRow.evaluate(row => row === document.activeElement && row.isConnected), true);
      assert.equal(await target.evaluate(row => {
        const list = row.parentElement, rect = row.getBoundingClientRect(), area = list.getBoundingClientRect();
        return rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
      }), true);
      assertPlayer(await identity(page));
      assert.deepEqual(detailReads, []);

      await trigger.click();
      await search.fill("Track 998");
      const input = await search.elementHandle();
      await page.evaluate(() => __musicListFixture.render());
      assert.equal(await input.evaluate(node => node.isConnected && node === document.activeElement && node.value === "Track 998"), true);
      await dialog.getByRole("button", { name: "播放「Synthetic Track 998」", exact: true }).click();
      await requested(detail); detail.release();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T998" && !__musicListFixture.audio().paused);
      assert.equal(await dialog.count(), 0);
      assert.deepEqual(detailReads, ["/api/music/tracks/T998"]);
    } finally { detail.release(); await page.close(); }
  });
  await run("queue order: search rows cannot operate after switching accounts", async () => {
    const page = await setup(20);
    const dialog = page.getByRole("dialog", { name: "搜索播放队列", exact: true });
    try {
      await page.getByRole("button", { name: "搜索播放队列", exact: true }).click();
      await dialog.getByRole("searchbox", { name: "搜索队列歌曲" }).fill("Track 20");
      const old = await dialog.getByRole("button", { name: "播放「Synthetic Track 20」", exact: true }).elementHandle();
      await page.evaluate(async () => {
        const { setAccountOwner } = await import("/js/account-owner.js");
        setAccountOwner(location.origin, "account:queueSearchFixture");
      });
      await old.evaluate(node => node.click());
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.evaluate(() => __musicListFixture.state.current?.id), "T1");
    } finally { await page.close(); }
  });
  for (const count of [300, 1000]) for (const removals of [1, 10]) await run(`queue order: ${count} tracks ${removals} removals retain all surviving rows and player`, async () => {
    const samples = [];
    for (let repeat = 0; repeat < 3; repeat++) {
      const page = await setup(count);
      try {
        const deltas = [];
        for (let index = 0; index < removals; index++) deltas.push(await page.evaluate(() => {
          const list = document.querySelector(".music-mobile-queue-list"), rows = [...list.children], row = rows[30];
          const button = row.querySelector('[aria-label="移出队列"]');
          window.__retiredRemovedRow = row; window.__retiredRemoveButton = button;
          button.focus({ preventScroll: true });
          const observer = new MutationObserver(() => {});
          observer.observe(list, { subtree: true, childList: true, characterData: true, attributes: true });
          const query = Element.prototype.querySelector, queryAll = Element.prototype.querySelectorAll;
          let selectorReads = 0;
          Element.prototype.querySelector = function (...args) { selectorReads++; return query.apply(this, args); };
          Element.prototype.querySelectorAll = function (...args) { selectorReads++; return queryAll.apply(this, args); };
          let synchronousClickMs;
          try { const started = performance.now(); button.click(); synchronousClickMs = performance.now() - started; }
          finally { Element.prototype.querySelector = query; Element.prototype.querySelectorAll = queryAll; }
          const records = observer.takeRecords(); observer.disconnect();
          const mutations = { entries: records.length, attributes: records.filter(record => record.type === "attributes").length,
            characterData: records.filter(record => record.type === "characterData").length,
            childList: records.filter(record => record.type === "childList").length,
            addedText: records.reduce((sum, record) => sum + [...record.addedNodes].filter(node => node.nodeType === Node.TEXT_NODE).length, 0) };
          const next = [...document.querySelector(".music-mobile-queue-list").children];
          return { synchronousClickMs, mutations, selectorReads, detached: rows.filter(node => !node.isConnected).length,
            preserved: next.every(node => rows.includes(node)),
            focusId: document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId,
            nextId: __musicListFixture.state.queue[30]?.id,
            focusedAction: document.activeElement.getAttribute("aria-label") };
        }));
        await frames(page);
        const result = await identity(page);
        samples.push({ ...result, detachedRows: deltas.map(delta => delta.detached),
          synchronousClickMs: deltas.reduce((sum, delta) => sum + delta.synchronousClickMs, 0),
          selectorReads: deltas.reduce((sum, delta) => sum + delta.selectorReads, 0),
          mutations: Object.fromEntries(Object.keys(deltas[0].mutations).map(key => [key, deltas.reduce((sum, delta) => sum + delta.mutations[key], 0)])) });
        if (!measureQueueRemoval) {
          assert(result.created <= 8 * removals, `single removals must create O(1) elements; got ${result.created} for ${removals} removals`);
          assertPlayer(result); assert.equal(result.shellCalls, 0);
          assert.equal(result.scrollTop, await page.evaluate(() => __queueSaved.scrollTop), "removal retains queue scrolling");
          assert.equal(await page.locator(queueRows).count(), count - removals);
          for (const delta of deltas) {
            assert.equal(delta.detached, 1, "only the removed row is retired");
            assert.equal(delta.preserved, true, "all surviving queue rows retain their nodes");
            assert.equal(delta.focusId, delta.nextId, "focus advances to the next surviving song");
            assert.equal(delta.focusedAction, "移出队列");
          }
          assert(samples.at(-1).mutations.entries <= 16 * removals, "queue removal DOM mutation entries stay constant per click");
          assert(samples.at(-1).selectorReads <= 40 * removals, "queue removal selector method reads stay constant per click");
        }
      } finally { await page.close(); }
    }
    const times = samples.map(sample => sample.synchronousClickMs);
    // Timing is diagnostic only. Mutation records additionally observe Text
    // replacement and attributes, which createElement instrumentation omits.
    console.log(JSON.stringify({ queueRemoval: legacyQueueRemoval ? "legacy" : legacyQueueRemovalTail ? "legacy-tail" : "current", count, removals,
      ...samples.at(-1), diagnosticSynchronousClickMs: { samples: times.map(value => Number(value.toFixed(2))),
        median: Number(median(times).toFixed(2)), repeats: samples.length } }));
  });
  if (measureQueueRemoval || legacyQueueRemoval || legacyQueueRemovalTail) return;
  await run("queue order: removal renumbers survivors and keeps their original move/remove actions live", async () => {
    const page = await setup(300);
    try {
      await page.evaluate(() => {
        const rows = document.querySelectorAll(".music-mobile-queue-item");
        window.__survivingQueueRow = rows[49];
        rows[30].querySelector('[aria-label="移出队列"]').click();
      });
      assert.equal(await page.evaluate(() => __survivingQueueRow.isConnected && document.querySelectorAll(".music-mobile-queue-item")[48] === __survivingQueueRow), true);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll(".music-mobile-queue-item")].every((row, index) =>
        row.dataset.trackId === __musicListFixture.state.queue[index].id)), true,
      "surviving row identities follow the shortened queue without eager position attributes");
      await page.evaluate(() => __survivingQueueRow.querySelector('[aria-label="上移"]').click());
      assert.equal(await page.evaluate(() => __musicListFixture.state.queue[47].id), "T50", "a retained row's original handler uses its new position");
      assertPlayer(await identity(page));
      assert.equal(await page.evaluate(() => document.querySelector(".music-mobile-queue-heading small").textContent), "299 首");
    } finally { await page.close(); }
  });
  await run("queue order: painted CSS counters show 01 99 100 and 1000 across removal and movement", async () => {
    const page = await setup(1000);
    try {
      await page.evaluate(() => {
        const f = __musicListFixture; f.state.current = f.state.data.tracks[1]; f.render();
      });
      await frames(page);
      const before = await paintedQueueCounters(page, ["T1", "T99", "T100", "T1000"]);
      assert.deepEqual(before, { T1: "01", T99: "99", T100: "100", T1000: "1000" });
      assert.equal(await page.locator('.music-mobile-queue-item[data-track-id="T2"] .music-mobile-queue-index .music-mobile-playing-bars').count(), 1);
      assert.equal(await page.locator('.music-mobile-queue-item[data-track-id="T2"] .music-mobile-queue-index').getAttribute("aria-hidden"), "true");
      await page.evaluate(() => {
        const list = document.querySelector(".music-mobile-queue-list"), row = list.querySelector('[data-track-id="T97"]');
        list.scrollTop = row.offsetTop - list.offsetTop;
      });
      const screenshotPath = path.join(os.tmpdir(), `fanhao-queue-counter-${process.pid}.png`);
      await page.screenshot({ path: screenshotPath });
      console.log(JSON.stringify({ queueCounterScreenshot: screenshotPath, paintedBefore: before }));
      await page.locator('.music-mobile-queue-item[data-track-id="T31"] [aria-label="移出队列"]').evaluate(button => button.click());
      assert.deepEqual(await paintedQueueCounters(page, ["T1", "T99", "T100", "T101", "T1000"]),
        { T1: "01", T99: "98", T100: "99", T101: "100", T1000: "999" });
      await clickMove(page, "T1000", "上移");
      assert.deepEqual(await paintedQueueCounters(page, ["T1000", "T999"]), { T1000: "998", T999: "999" });
      assert.equal(await page.locator('.music-mobile-queue-item[data-track-id="T2"] .music-mobile-queue-index .music-mobile-playing-bars').count(), 1,
        "CSS numbering does not replace the current track's playback bars");
    } finally { await page.close(); }
  });
  await run("queue order: first and last removals update boundary disabling and never remove the current song", async () => {
    const page = await setup(3);
    try {
      await clickMove(page, "T2", "上移");
      await page.evaluate(() => document.querySelector(".music-mobile-queue-item").querySelector('[aria-label="移出队列"]').click());
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T3"]);
      assert.equal(await page.locator(queueRows).first().getByRole("button", { name: "上移", exact: true }).isDisabled(), true);
      await page.locator(queueRows).last().getByRole("button", { name: "移出队列", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1"]);
      assert.equal(await page.locator(queueRows).first().getByRole("button", { name: "下移", exact: true }).isDisabled(), true);
      const blocked = await page.evaluate(() => {
        const row = document.querySelector(".music-mobile-queue-item"), remove = row.querySelector('[aria-label="移出队列"]'), queue = __musicListFixture.state.queue;
        const disabled = remove.disabled; remove.click(); remove.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return { disabled, untouched: queue === __musicListFixture.state.queue, focusInCurrent: row.contains(document.activeElement),
          focusDisabled: Boolean(document.activeElement.disabled) };
      });
      assert.deepEqual(blocked, { disabled: true, untouched: true, focusInCurrent: true, focusDisabled: false });
      assertPlayer(await identity(page));
      assert.equal(await page.getByRole("button", { name: "清空其他歌曲", exact: true }).isDisabled(), true);
    } finally { await page.close(); }
  });
  await run("queue order: a removed row and its detached controls cannot remove or play another song", async () => {
    const page = await setup(300);
    try {
      await page.evaluate(() => {
        window.__deletedQueueRow = document.querySelectorAll(".music-mobile-queue-item")[30];
        window.__deletedQueueButton = __deletedQueueRow.querySelector('[aria-label="移出队列"]');
        __deletedQueueButton.click();
      });
      const before = requests.length;
      const after = await page.evaluate(() => {
        const queue = __musicListFixture.state.queue, status = __musicListFixture.state.status, created = __created;
        __deletedQueueButton.click(); __deletedQueueRow.click();
        __deletedQueueRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        return { connected: __deletedQueueRow.isConnected, queue: queue === __musicListFixture.state.queue,
          status: status === __musicListFixture.state.status, created: __created - created };
      });
      assert.deepEqual(after, { connected: false, queue: true, status: true, created: 0 });
      assert.equal(requests.length, before); assertPlayer(await identity(page));
    } finally { await page.close(); }
  });
  await run("queue order: native Enter and Space remove once and keep focus when only the current song remains", async () => {
    const page = await setup(3);
    try {
      const before = requests.length;
      await page.locator(queueRows).nth(1).getByRole("button", { name: "移出队列", exact: true }).focus();
      await page.keyboard.press("Enter"); await frames(page);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1", "T3"]);
      assert.deepEqual(await page.evaluate(() => ({ track: document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId,
        action: document.activeElement.getAttribute("aria-label") })), { track: "T3", action: "移出队列" });
      await page.keyboard.press("Space"); await frames(page);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T1"]);
      assert.equal(await page.evaluate(() => document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId), "T1");
      assert.equal(await page.evaluate(() => Boolean(document.activeElement.disabled)), false);
      assert.equal(requests.length, before, "native remove keys cannot activate track playback");
      assertPlayer(await identity(page));
    } finally { await page.close(); }
  });
  await run("queue order: deleting an unplayed first preview rebuilds its controls for the new song", async () => {
    const page = await setup(3);
    try {
      await page.evaluate(() => {
        const f = __musicListFixture; f.state.current = null; f.audio().paused = true; f.state.playing = false; f.render();
        window.__oldPreview = document.querySelector(".music-mobile-full-player");
        window.__oldPreviewDismiss = __oldPreview.querySelector(".music-mobile-full-dismiss");
        window.__oldPreviewRow = document.querySelector(".music-mobile-queue-item");
        __oldPreviewRow.querySelector('[aria-label="移出队列"]').click();
      });
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(track => track.id)), ["T2", "T3"]);
      assert.equal(await page.evaluate(() => __oldPreview.isConnected), false, "changing the unplayed preview replaces captured playback controls");
      assert.match(await page.locator(".music-mobile-full-track-info").innerText(), /Synthetic Track 2/);
      const before = requests.length;
      await page.evaluate(() => { __oldPreviewDismiss.click(); __oldPreviewRow.click(); });
      assert.equal(await page.evaluate(() => __musicListFixture.state.fullscreen && __musicListFixture.state.queueOpen && __musicListFixture.state.current === null), true);
      assert.equal(requests.length, before, "retired preview dismissal and row cannot control the replacement preview");
    } finally { await page.close(); }
  });
  await run("queue order: removing the final queued song keeps an outside playing track and focuses the empty sheet close", async () => {
    const page = await setup(1);
    try {
      await page.evaluate(() => {
        const f = __musicListFixture;
        // Browsing another collection can replace the queue while the former
        // selected track continues playing outside that queue.
        f.state.current = f.state.data.tracks[1]; f.render();
      });
      await frames(page);
      await page.evaluate(() => {
        window.__emptyQueueSaved = { full: document.querySelector(".music-mobile-full-player"),
          list: document.querySelector(".music-mobile-queue-list"), current: __musicListFixture.state.current };
        document.querySelector('.music-mobile-queue-item [aria-label="移出队列"]').focus({ preventScroll: true });
        document.querySelector('.music-mobile-queue-item [aria-label="移出队列"]').click();
      });
      assert.equal(await page.locator(queueRows).count(), 0);
      assert.match(await page.locator(".music-mobile-queue-list").innerText(), /队列里还没有歌曲/);
      assert.deepEqual(await page.evaluate(() => ({ full: __emptyQueueSaved.full === document.querySelector(".music-mobile-full-player"),
        list: __emptyQueueSaved.list === document.querySelector(".music-mobile-queue-list"), current: __emptyQueueSaved.current === __musicListFixture.state.current,
        closeFocused: document.activeElement === document.querySelector(".music-mobile-sheet-close"),
        paused: __musicListFixture.audio().paused, time: __musicListFixture.audio().currentTime })),
      { full: true, list: true, current: true, closeFocused: true, paused: false, time: 41 });
      assert.equal(await page.getByRole("button", { name: "清空其他歌曲", exact: true }).isDisabled(), true);
      assert.equal(await page.getByRole("button", { name: "存为歌单", exact: true }).isDisabled(), true);
    } finally { await page.close(); }
  });
  for (const transition of ["source", "account", "navigation"]) await run(`queue order: ${transition} invalidates the original remove button`, async () => {
    const page = await setup(300);
    try {
      await page.evaluate(async transition => {
        window.__oldRemoveButton = document.querySelectorAll(".music-mobile-queue-item")[30].querySelector('[aria-label="移出队列"]');
        if (transition === "source") __fixtureActiveUrl = __fixtureAlternateUrl;
        else if (transition === "account") { const { setAccountOwner } = await import("/js/account-owner.js"); setAccountOwner(location.origin, "account:removeB"); }
        else await __fixtureRoute({ mode: "library", dashboard: "0", favorite: "1" });
        window.__removeScopeSnapshot = { queue: __musicListFixture.state.queue, status: __musicListFixture.state.status,
          current: __musicListFixture.state.current, shell: document.querySelector(".music-mobile-shell") };
        __created = 0;
      }, transition);
      await page.evaluate(() => __oldRemoveButton.click()); await frames(page);
      assert.deepEqual(await page.evaluate(() => ({ queue: __musicListFixture.state.queue === __removeScopeSnapshot.queue,
        status: __musicListFixture.state.status === __removeScopeSnapshot.status, current: __musicListFixture.state.current === __removeScopeSnapshot.current,
        shell: document.querySelector(".music-mobile-shell") === __removeScopeSnapshot.shell, created: __created })),
      { queue: true, status: true, current: true, shell: true, created: 0 });
    } finally { await page.close(); }
  });
  await run("queue order: real Enter and Space move once without activating row playback and keep boundary focus", async () => {
    const page = await setup(300);
    try {
      const beforeRequests = requests.length;
      const second = page.locator(queueRows).nth(1).getByRole("button", { name: "上移", exact: true });
      await second.focus(); await page.keyboard.press("Enter"); await frames(page);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.slice(0, 3).map(track => track.id)), ["T2", "T1", "T3"]);
      assert.equal(await page.locator(queueRows).first().getByRole("button", { name: "上移", exact: true }).isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => ({ id: document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId,
        action: document.activeElement.getAttribute("aria-label"), disabled: document.activeElement.disabled })), { id: "T2", action: "下移", disabled: false });
      await page.keyboard.press("Space"); await frames(page);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.slice(0, 3).map(track => track.id)), ["T1", "T2", "T3"]);
      const penultimate = page.locator(queueRows).nth(298).getByRole("button", { name: "下移", exact: true });
      await penultimate.focus(); await page.keyboard.press("Space"); await frames(page);
      assert.equal(await page.locator(queueRows).last().getByRole("button", { name: "下移", exact: true }).isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => ({ id: document.activeElement.closest(".music-mobile-queue-item")?.dataset.trackId,
        action: document.activeElement.getAttribute("aria-label"), disabled: document.activeElement.disabled })), { id: "T299", action: "上移", disabled: false });
      assert.equal(requests.length, beforeRequests, "descendant keys reorder without opening tracks or issuing playback requests");
      assertPlayer(await identity(page));
    } finally { await page.close(); }
  });
  await run("queue order: moved rows and buttons cannot replay actions after closing and reopening", async () => {
    const page = await setup(300);
    try {
      const moved = await clickMove(page);
      assert.equal(moved.retained, 300);
      await page.getByRole("button", { name: "关闭队列", exact: true }).click();
      await page.locator(".music-mobile-full-queue").click();
      await page.getByRole("button", { name: "整理队列", exact: true }).click();
      assert.equal(await page.locator(`${queueRows}[data-track-id="T31"]`).count(), 1);
      const before = requests.length;
      const result = await page.evaluate(async () => {
        const queue = __musicListFixture.state.queue, status = __musicListFixture.state.status, created = __created;
        __retiredQueueButton.click();
        __retiredQueueRow.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        __retiredQueueRow.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
        return { detached: !__retiredQueueRow.isConnected, sameQueue: queue === __musicListFixture.state.queue,
          sameStatus: status === __musicListFixture.state.status, created: __created - created };
      });
      assert.deepEqual(result, { detached: true, sameQueue: true, sameStatus: true, created: 0 });
      assert.equal(requests.length, before);
      const playback = await identity(page);
      assert.equal(playback.rowsMatchQueue, true);
      assert.equal(playback.audio, true);
      assert.equal(playback.current, true);
      assert.equal(playback.time, 41);
      assert.equal(playback.paused, false);
    } finally { await page.close(); }
  });
  for (const failure of [false, true]) await run(`queue order: current save ${failure ? "failure rolls back" : "success acknowledges"} without replacing player or queue container`, async () => {
    const page = await setup(300, true), gate = hold(url => url.pathname === "/api/music/playlists/queue-fixture/tracks/order",
      { playlist: { id: "queue-fixture", name: "Saved synthetic queue", trackCount: 300 } }, failure ? "controlled queue save failure" : "");
    try {
      await clickMove(page); await requested(gate);
      assert.equal(gate.method, "PUT"); assert.deepEqual(gate.input.trackIds.slice(28, 32), ["T29", "T31", "T30", "T32"]);
      await page.evaluate(() => { __created = 0; __shellCalls.length = 0; });
      gate.release(); await page.evaluate(() => Promise.all(__queueOrderTasks)); await frames(page);
      const result = await identity(page); assertPlayer(result); assert.equal(result.shellCalls, 0);
      assert.equal(result.scrollTop, await page.evaluate(() => __queueSaved.scrollTop), "save completion retains queue scrolling");
      assert.equal(result.status, failure ? "controlled queue save failure" : "歌单顺序已保存");
      assert.equal(await page.locator(".music-mobile-queue-status").innerText(), result.status);
      assert.equal(await page.evaluate(() => __musicListFixture.state.queue[29].id), failure ? "T30" : "T31");
      assert(result.created <= (failure ? 300 * 20 : 0), "save success creates no nodes; failed rollback is bounded by the queue size");
    } finally { gate.release(); await page.close(); }
  });
  for (const focus of ["toolbar", "unaffected row"]) await run(`queue order: rollback preserves a later focus on ${focus}`, async () => {
    const page = await setup(1000, true), gate = hold(url => url.pathname === "/api/music/playlists/queue-fixture/tracks/order", null, "controlled focus rollback");
    try {
      await clickMove(page); await requested(gate);
      await page.evaluate(focus => {
        const target = focus === "toolbar" ? document.querySelector(".music-mobile-queue-toolbar .music-mobile-queue-tool")
          : document.querySelectorAll(".music-mobile-queue-item")[5].querySelector('[aria-label="上移"]');
        target.focus({ preventScroll: true }); window.__laterQueueFocus = target;
      }, focus);
      gate.release(); await page.evaluate(() => Promise.all(__queueOrderTasks)); await frames(page);
      assert.equal(await page.evaluate(() => document.activeElement === __laterQueueFocus && __laterQueueFocus.isConnected), true,
        "a delayed rollback keeps the user's currently focused unaffected control");
      const result = await identity(page); assertPlayer(result);
      assert.equal(result.scrollTop, await page.evaluate(() => __queueSaved.scrollTop));
    } finally { gate.release(); await page.close(); }
  });
  for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) await run(`queue order: long save errors fit and scroll at ${viewport.width}x${viewport.height}`, async () => {
    const page = await setup(1000, true, viewport);
    const message = "保存排序失败，请稍后重试。".repeat(30) + "LongUnbrokenSyntheticError".repeat(100);
    const gate = hold(url => url.pathname === "/api/music/playlists/queue-fixture/tracks/order", null, message);
    try {
      await clickMove(page); await requested(gate);
      gate.release(); await page.evaluate(() => Promise.all(__queueOrderTasks)); await frames(page);
      const layout = await page.evaluate(() => {
        const status = document.querySelector(".music-mobile-queue-status"), list = document.querySelector(".music-mobile-queue-list"),
          sheet = document.querySelector(".music-mobile-queue-sheet"), close = sheet.querySelector(".music-mobile-sheet-close");
        const box = node => { const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height }; };
        const before = status.scrollTop; status.scrollTop = status.scrollHeight;
        return { status: box(status), list: box(list), sheet: box(sheet), close: box(close), statusHidden: status.hidden,
          text: status.textContent, statusScrolls: status.scrollHeight > status.clientHeight && status.scrollTop > before,
          horizontalOverflow: status.scrollWidth > status.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth,
          width: innerWidth, height: innerHeight };
      });
      assert.equal(layout.text, message); assert.equal(layout.statusHidden, false); assert.equal(layout.statusScrolls, true);
      assert.equal(layout.horizontalOverflow, false, "long CJK and unbroken error text cannot widen the sheet or page");
      assert(layout.status.top >= layout.sheet.top && layout.status.bottom <= layout.sheet.bottom);
      assert(layout.close.top >= 0 && layout.close.bottom <= layout.height && layout.close.right <= layout.width);
      assert(layout.list.height >= 32, "the bounded status leaves room for a complete queue action in short landscape");
      const result = await identity(page); assertPlayer(result);
      assert.equal(result.scrollTop, await page.evaluate(() => __queueSaved.scrollTop), "error wrapping retains the queue's scroll position");
    } finally { gate.release(); await page.close(); }
  });
  for (const transition of ["source", "account", "navigation"]) for (const failure of [false, true]) await run(`queue order: ${transition} retires a late save ${failure ? "failure" : "success"}`, async () => {
    const page = await setup(300, true), gate = hold(url => url.pathname === "/api/music/playlists/queue-fixture/tracks/order",
      { playlist: { id: "queue-fixture", name: "Retired synthetic save" } }, failure ? "retired queue failure" : "");
    try {
      await clickMove(page); await requested(gate);
      await page.evaluate(async transition => {
        if (transition === "source") __fixtureActiveUrl = __fixtureAlternateUrl;
        else if (transition === "account") {
          const { setAccountOwner } = await import("/js/account-owner.js"); setAccountOwner(location.origin, "account:queueB");
        } else await __fixtureRoute({ mode: "library", dashboard: "0", favorite: "1" });
        window.__queueRetiredSnapshot = { queue: __musicListFixture.state.queue, status: __musicListFixture.state.status,
          playlist: __musicListFixture.state.playlist, shell: document.querySelector(".music-mobile-shell"), current: __musicListFixture.state.current };
        __created = 0; __shellCalls.length = 0;
      }, transition);
      assert.notEqual(gate.closed, true, "UI retirement does not cancel an accepted order PUT");
      gate.release(); await page.evaluate(() => Promise.all(__queueOrderTasks)); await frames(page);
      assert.deepEqual(await page.evaluate(() => {
        const old = __queueRetiredSnapshot, f = __musicListFixture;
        return { queue: old.queue === f.state.queue, status: old.status === f.state.status,
          playlist: old.playlist === f.state.playlist, shell: old.shell === document.querySelector(".music-mobile-shell"),
          current: old.current === f.state.current, created: __created, shellCalls: __shellCalls.length };
      }), { queue: true, status: true, playlist: true, shell: true, current: true, created: 0, shellCalls: 0 });
      assert.equal(gate.closed, true, "an accepted order request is allowed to settle after UI retirement");
    } finally { gate.release(); await page.close(); }
  });
}

async function geometry(page) {
  return page.evaluate(selector => {
    const rows = [...document.querySelectorAll(selector)], first = rows[0], last = rows.at(-1), style = getComputedStyle(first);
    // The row's own box stays visible for layout/observers; its descendants are skipped.
    return { count: rows.length, first: first.getBoundingClientRect().height, last: last.getBoundingClientRect().height, bodyHeight: document.body.offsetHeight, contentVisibility: style.contentVisibility, intrinsic: style.containIntrinsicBlockSize, gap: getComputedStyle(first.parentElement).rowGap, skippedTail: !last.firstElementChild.checkVisibility({ contentVisibilityAuto: true }) };
  }, flatRows);
}
async function layoutSamples(page, body) {
  const samples = [];
  for (let repeat = 0; repeat < 5; repeat++) {
    await page.evaluate(() => { window.scrollTo(0, 0); void document.body.offsetHeight; });
    samples.push(await page.evaluate(body => {
      const start = performance.now(); __musicListFixture.seed(body); const rendered = performance.now();
      const height = document.body.offsetHeight, laidOut = performance.now();
      return { renderMs: rendered - start, layoutMs: laidOut - rendered, height };
    }, body));
    await frames(page);
  }
  return { renderMs: median(samples.map(sample => sample.renderMs)), layoutMs: median(samples.map(sample => sample.layoutMs)), height: samples.at(-1).height };
}
async function verifyCollectionDetailLayout() {
  for (const kind of ["artist", "album-no-art", "album-has-art"]) await run(`collection detail ${kind}: complete names and touch controls preserve playback on resize`, async () => {
    const page = await newPage({ width: 320 });
    const suffix = `TAIL_${kind}_9Z`;
    const title = "合成超长音乐名称用于确认手机详情能够显示完整内容".repeat(5)
      + "ContinuousLatinTitleWithoutSpaces".repeat(5) + suffix;
    const artist = kind === "artist", artwork = kind === "album-has-art" ? "/synthetic/cover/1.svg" : "";
    const body = data(2, 0, { total: 2, hasMore: false,
      tracks: [1, 2].map(index => track(index, { artist: artist ? title : "合成歌手", album: artist ? "合成专辑" : title, coverUrl: artwork })),
      artists: [{ id: "S", name: artist ? title : "合成歌手", language: "国语", albumCount: 1, trackCount: 2 }],
      albums: [{ id: "A", artistId: "S", artistName: "合成歌手", title: artist ? "合成专辑" : title, year: "2026", coverUrl: artwork, trackCount: 2 }]
    });
    const geometry = tail => page.evaluate(tail => {
      const hero = document.querySelector(".music-mobile-collection-detail"), title = hero.querySelector(".music-mobile-collection-identity strong");
      const text = title.firstChild, range = document.createRange();
      range.setStart(text, text.textContent.length - tail.length); range.setEnd(text, text.textContent.length);
      const box = title.getBoundingClientRect(), tailBoxes = [...range.getClientRects()], style = getComputedStyle(title);
      const controls = [...document.querySelectorAll(".music-mobile-collection-actions button, .music-mobile-collection-list-head button")];
      return {
        text: title.textContent, noArt: hero.classList.contains("no-art"),
        tailVisible: tailBoxes.length > 0 && tailBoxes.every(rect => rect.width > 0 && rect.height > 0
          && rect.left >= box.left - 3 && rect.right <= box.right + 3 && rect.top >= box.top - 3 && rect.bottom <= box.bottom + 3),
        controls: controls.map(button => { const rect = button.getBoundingClientRect(); return { label: button.textContent.trim(),
          touch: rect.width >= 44 && rect.height >= 44, inside: rect.left >= 0 && rect.right <= innerWidth }; }),
        overflow: document.documentElement.scrollWidth > innerWidth,
        // Tight line-height can leave visible glyph ink a couple of pixels beyond
        // the line box. Height overflow signals truncation only when it is clipped.
        titleClipped: title.scrollHeight > title.clientHeight + 1 && style.overflowY !== "visible",
        titleScrollHeight: title.scrollHeight, titleClientHeight: title.clientHeight,
        titleOverflowY: style.overflowY, titleHeight: box.height, lineHeight: Number.parseFloat(style.lineHeight),
        extraTitleActions: hero.querySelector(".music-mobile-collection-identity").querySelectorAll("button, a, summary").length,
        heroButtons: hero.querySelectorAll("button").length
      };
    }, tail);
    const playback = () => page.evaluate(() => ({
      sameAudio: __collectionAudio === __musicListFixture.audio(),
      sameMini: __collectionMini === document.querySelector(".music-mobile-mini-player") && __collectionMini.isConnected,
      sameQueue: __collectionQueue === __musicListFixture.state.queue,
      current: __musicListFixture.state.current?.id, time: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused
    }));
    try {
      await page.evaluate(({ body, artist }) => {
        const f = __musicListFixture;
        f.seed(body, { mode: "library", dashboard: false, query: "", searchOpen: false, artistId: "S", albumId: artist ? "" : "A",
          current: body.tracks[0], playing: true, loading: false, loadingMore: false });
        f.audio().paused = false; f.audio().currentTime = 57;
        window.__collectionAudio = f.audio(); window.__collectionMini = document.querySelector(".music-mobile-mini-player"); window.__collectionQueue = f.state.queue;
      }, { body, artist });
      await frames(page);
      for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await frames(page);
        const actual = await geometry(suffix), context = `${kind} at ${viewport.width}px`;
        assert.equal(actual.text, title); assert.equal(actual.noArt, kind !== "album-has-art");
        assert.equal(actual.tailVisible, true, `${context}: the unique title suffix Range must fit inside its title box`);
        assert.equal(actual.titleClipped, false, `${context}: title text must not be clipped (${actual.titleScrollHeight}/${actual.titleClientHeight}, overflow ${actual.titleOverflowY})`);
        assert.deepEqual(actual.controls.map(control => control.label), ["播放全部", "随机播放", "定位"]);
        assert(actual.controls.every(control => control.touch && control.inside), `${context}: playback and locate controls need 44px touch boxes inside the viewport`);
        assert.equal(actual.overflow, false, `${context}: continuous Latin text must not widen the document`);
        assert.deepEqual(await playback(), { sameAudio: true, sameMini: true, sameQueue: true, current: "T1", time: 57, paused: false });
        await page.locator(".music-mobile-collection-list-head button").click(); await frames(page);
        await page.waitForFunction(() => document.querySelector('.music-mobile-list [data-track-id="T1"]').classList.contains("locating"));
        assert.deepEqual(await playback(), { sameAudio: true, sameMini: true, sameQueue: true, current: "T1", time: 57, paused: false });
      }
      await page.evaluate(() => {
        const f = __musicListFixture;
        f.state.data.artists[0].name = "短名"; f.state.data.albums[0].title = "短名";
        f.state.data.tracks.forEach(track => { track.artist = "短名"; track.album = "短名"; });
        f.render();
      });
      await page.setViewportSize({ width: 320, height: 568 }); await frames(page);
      const short = await geometry("短名");
      assert.equal(short.text, "短名"); assert.equal(short.tailVisible, true);
      assert.equal(short.titleClipped, false);
      assert(short.titleHeight <= short.lineHeight + 2, `${kind}: a short name should retain a single line`);
      assert.equal(short.extraTitleActions, 0); assert.equal(short.heroButtons, 3, "Short names need only Back and the existing two playback actions");
      assert.equal(short.overflow, false);
    } finally { await page.close(); }
  });
}

async function verifyPlaylistDetailLayout() {
  for (const kind of ["playlist", "empty", "smart"]) await run(`playlist detail ${kind}: full legal text and reachable controls retain the mounted player`, async () => {
    const page = await newPage({ width: 320 }), smart = kind === "smart", empty = kind === "empty";
    const titleTail = `TITLE_${kind}_9Z`, descriptionTail = `DESC_${kind}_7Q`;
    const title = smart
      ? "智能歌单长名称压力样本".repeat(12) + "ContinuousLatinSmartName".repeat(5) + titleTail
      : "合法自建歌单中文名称ContinuousLatinTitle".repeat(4).slice(0, 80 - titleTail.length) + titleTail;
    const description = smart ? "FLAC、WAV、ALAC 或 24bit/48kHz 以上音频。"
      : "合法歌单说明包含中文和ContinuousLatinDescription".repeat(12).slice(0, 300 - descriptionTail.length) + descriptionTail;
    if (!smart) { assert.equal(title.length, 80); assert.equal(description.length, 300); }
    const id = smart ? "hires" : "layout-playlist", metadata = { id, name: title, description, trackCount: empty ? 0 : 2 };
    const body = data(empty ? 0 : 2, 0, { total: empty ? 0 : 2, hasMore: false, [smart ? "smartPlaylist" : "playlist"]: metadata });
    const heroSelector = smart ? ".music-mobile-auto-hero" : ".music-mobile-playlist-hero";
    const identitySelector = smart ? ".music-mobile-auto-identity" : ".music-mobile-playlist-identity";
    const read = () => page.evaluate(({ heroSelector, identitySelector, titleTail, descriptionTail, smart }) => {
      const hero = document.querySelector(heroSelector), identity = hero.querySelector(identitySelector);
      const textGeometry = (node, tail) => {
        const text = node.firstChild, range = document.createRange(), box = node.getBoundingClientRect(), style = getComputedStyle(node);
        range.setStart(text, text.textContent.length - tail.length); range.setEnd(text, text.textContent.length);
        const rects = [...range.getClientRects()];
        return { text: node.textContent, tailVisible: rects.length > 0 && rects.every(rect => rect.width > 0 && rect.height > 0
          && rect.left >= box.left - 3 && rect.right <= box.right + 3 && rect.top >= box.top - 3 && rect.bottom <= box.bottom + 3),
          clipped: (node.scrollHeight > node.clientHeight + 1 && style.overflowY !== "visible")
            || (node.scrollWidth > node.clientWidth + 1 && style.overflowX !== "visible") };
      };
      const controls = [...document.querySelectorAll(`${heroSelector} button[aria-label='管理歌单'], .music-mobile-playlist-primary-actions button, .music-mobile-playlist-list-head button, .music-mobile-playlist-empty button`)];
      return {
        title: textGeometry(identity.querySelector("strong"), titleTail),
        description: smart ? null : textGeometry(identity.querySelector("em"), descriptionTail),
        controls: controls.map(button => { const box = button.getBoundingClientRect(); return { label: button.getAttribute("aria-label") || button.textContent.trim(),
          touch: box.width >= 44 && box.height >= 44, inside: box.left >= 0 && box.right <= innerWidth }; }),
        management: hero.querySelectorAll("button[aria-label='管理歌单']").length,
        overflow: document.documentElement.scrollWidth > innerWidth
      };
    }, { heroSelector, identitySelector, titleTail, descriptionTail, smart });
    const playback = () => page.evaluate(() => {
      const f = __musicListFixture, saved = __playlistLayout;
      return { hero: saved.hero.isConnected && saved.hero === document.querySelector(saved.selector),
        audio: saved.audio === f.audio(), mini: saved.mini.isConnected && saved.mini === document.querySelector(".music-mobile-mini-player"),
        queue: saved.queue === f.state.queue, current: f.state.current?.id, position: f.audio().currentTime, paused: f.audio().paused };
    });
    const expectedPlayback = { hero: true, audio: true, mini: true, queue: true, current: "T1", position: 37.5, paused: false };
    try {
      await page.evaluate(({ body, smart, id, heroSelector }) => {
        const f = __musicListFixture;
        f.seed(body, { mode: smart ? "smart" : "playlist", dashboard: false, smartId: smart ? id : "", playlistId: smart ? "" : id,
          artistId: "", albumId: "", query: "", searchOpen: false, loading: false, loadingMore: false,
          current: body.tracks[0] || { id: "T1", title: "正在播放的合成歌曲", durationMs: 180000 }, playing: true });
        f.audio().paused = false; f.audio().currentTime = 37.5;
        window.__playlistLayout = { selector: heroSelector, hero: document.querySelector(heroSelector), audio: f.audio(),
          mini: document.querySelector(".music-mobile-mini-player"), queue: f.state.queue };
      }, { body, smart, id, heroSelector });
      await frames(page);
      for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await frames(page);
        const actual = await read(), context = `${kind} at ${viewport.width}px`;
        assert.equal(actual.title.text, title); assert.equal(actual.title.tailVisible, true, `${context}: the nonzero title suffix Range must remain inside the title`);
        assert.equal(actual.title.clipped, false, `${context}: title text must not be clipped`);
        if (!smart) {
          assert.equal(actual.description.text, description); assert.equal(actual.description.tailVisible, true, `${context}: all 300 description characters must remain visible`);
          assert.equal(actual.description.clipped, false);
        }
        assert.deepEqual(actual.controls.map(control => control.label), smart ? ["随机播放", "播放全部", "定位"]
          : empty ? ["管理歌单", "添加歌曲"] : ["管理歌单", "随机播放", "播放全部", "定位", "添加歌曲"]);
        assert(actual.controls.every(control => control.touch && control.inside), `${context}: every target needs 44px touch size without horizontal overflow`);
        assert.equal(actual.management, smart ? 0 : 1); assert.equal(actual.overflow, false);
        assert.deepEqual(await playback(), expectedPlayback);
        if (!smart) {
          const trigger = page.locator(heroSelector).getByRole("button", { name: "管理歌单", exact: true });
          assert.equal(await trigger.getAttribute("aria-haspopup"), "dialog");
          await trigger.click();
          const dialog = page.getByRole("dialog", { name: "管理歌单", exact: true });
          await dialog.waitFor(); assert.equal(await dialog.count(), 1);
          assert.deepEqual(await playback(), expectedPlayback);
          assert.deepEqual(await dialog.locator(".mobile-action-sheet-option").allTextContents(), ["编辑歌单", "删除歌单"]);
          for (const button of await dialog.locator(".mobile-action-sheet-option").all()) {
            assert.equal(await button.isVisible(), true);
            await button.scrollIntoViewIfNeeded();
            const target = await button.evaluate(button => {
              const box = button.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
              return { touch: box.width >= 44 && box.height >= 44,
                reachable: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && (hit === button || button.contains(hit)),
                overflow: document.documentElement.scrollWidth > innerWidth };
            });
            assert.deepEqual(target, { touch: true, reachable: true, overflow: false }, `${context}: menu actions must be scrollable into an unobscured touch position`);
          }
          await dialog.getByRole("button", { name: "关闭管理歌单", exact: true }).click();
          assert.equal(await dialog.count(), 0);
          assert.equal(await trigger.evaluate(button => document.activeElement === button), true, `${context}: visible close restores the management trigger focus`);
          assert.deepEqual(await playback(), expectedPlayback);
        }
        if (!empty) {
          await page.locator(".music-mobile-playlist-list-head").getByRole("button", { name: "定位", exact: true }).click(); await frames(page);
          await page.waitForFunction(() => document.querySelector('.music-mobile-list [data-track-id="T1"]').classList.contains("locating"));
          assert.deepEqual(await playback(), expectedPlayback);
        }
      }
      if (smart) {
        await page.evaluate(() => { __musicListFixture.state.data.smartPlaylist.name = "无损与高解析"; __musicListFixture.render(); });
        await page.setViewportSize({ width: 320, height: 568 }); await frames(page);
        const normal = await page.locator(`${identitySelector} strong`).evaluate(title => ({ text: title.textContent,
          singleLine: title.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(title).lineHeight) + 2 }));
        assert.deepEqual(normal, { text: "无损与高解析", singleLine: true });
      }
    } finally { await page.close(); }
  });
}

async function verifyMusicSortFilterLayout() {
  const prepare = async (page, body = data(2, 0, { hasMore: false, total: 2 }), options = {}) => {
    await page.evaluate(({ body, options }) => {
      const f = __musicListFixture;
      f.seed(body, { mode: "library", dashboard: false, query: "", searchOpen: false, smartId: "", playlistId: "", artistId: "", albumId: "",
        language: "", genre: "", sort: "album", artistSort: "count", albumSort: "updated", libraryFiltersOpen: false, sortSheetOpen: false,
        current: body.tracks[0], playing: true, loading: false, loadingMore: false, ...options });
      f.audio().paused = false; f.audio().currentTime = 37.5;
      window.__controlPlayback = { audio: f.audio(), current: f.state.current, queue: f.state.queue,
        input: document.querySelector(".music-mobile-search-input") };
    }, { body, options });
    await frames(page);
  };
  const playback = (page, { queue = true, input = false } = {}) => page.evaluate(({ queue, input }) => {
    const f = __musicListFixture, saved = __controlPlayback;
    return { audio: f.audio() === saved.audio, current: f.state.current === saved.current, position: f.audio().currentTime, paused: f.audio().paused,
      ...(queue ? { queue: f.state.queue === saved.queue } : {}),
      ...(input ? { input: saved.input.isConnected && document.querySelector(".music-mobile-search-input") === saved.input } : {}) };
  }, { queue, input });
  const expected = { audio: true, current: true, position: 37.5, paused: false, queue: true };
  const target = async (locator, context) => {
    await locator.scrollIntoViewIfNeeded();
    assert.deepEqual(await locator.evaluate(node => {
      const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { touch: box.width >= 44 && box.height >= 44, inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
        hit: hit === node || node.contains(hit), overflow: document.documentElement.scrollWidth > innerWidth };
    }), { touch: true, inside: true, hit: true, overflow: false }, context);
  };
  await run("library sort rating: sticky completion/current choice and closing focus preserve playback", async () => {
    const page = await newPage({ routeNavigation: true });
    try {
      await prepare(page, undefined, { sort: "rating" });
      for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await frames(page);
        for (const close of ["done", "backdrop", "current"]) {
          await page.locator(".music-mobile-focused-library-sort").click(); await frames(page);
          const sheet = page.getByRole("dialog", { name: "选择排序方式", exact: true });
          const active = sheet.locator(".music-mobile-library-sort-choice.active");
          assert.equal(await active.locator("strong").textContent(), "评分");
          assert.equal(await active.evaluate(node => document.activeElement === node), true);
          const geometry = () => sheet.evaluate(sheet => {
            const head = sheet.querySelector("header").getBoundingClientRect(), done = sheet.querySelector("header button"), box = done.getBoundingClientRect();
            const current = sheet.querySelector(".active").getBoundingClientRect(), bounds = sheet.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return { done: box.top >= 0 && box.bottom <= innerHeight && (hit === done || done.contains(hit)),
              current: current.top >= head.bottom - 1 && current.bottom <= bounds.bottom + 1,
              header: Math.abs(head.top - bounds.top) <= 1, overflow: document.documentElement.scrollWidth > innerWidth };
          });
          assert.deepEqual(await geometry(), { done: true, current: true, header: true, overflow: false });
          await sheet.evaluate(node => { node.scrollTop = node.scrollHeight; }); await frames(page);
          assert.deepEqual(await geometry(), { done: true, current: true, header: true, overflow: false });
          if (close === "done") await sheet.getByRole("button", { name: "完成", exact: true }).click();
          if (close === "backdrop") await page.locator(".music-mobile-library-sort-backdrop").click({ position: { x: 5, y: 5 } });
          if (close === "current") await active.click();
          await frames(page); assert.equal(await sheet.count(), 0);
          assert.equal(await page.locator(".music-mobile-focused-library-sort").evaluate(node => document.activeElement === node), true);
          assert.equal(await page.evaluate(() => __musicListFixture.state.sort), "rating");
          assert.deepEqual(await playback(page), expected);
        }
      }
    } finally { await page.close(); }
  });
  await run("library facets: wrapped labels, actual album/reset requests and closing focus retain playback", async () => {
    const page = await newPage({ routeNavigation: true });
    const artistName = "合成长歌手名称用于筛选完整显示".repeat(3) + "ContinuousLatinArtistTAIL_A";
    const albumName = "合成长专辑名称用于筛选完整显示".repeat(3) + "ContinuousLatinAlbumTAIL_B";
    const body = data(2, 0, { hasMore: false, total: 2,
      artists: [{ id: "S", name: artistName, trackCount: 2 }], albums: [{ id: "A", title: albumName, artistName, trackCount: 2 }],
      languages: [{ name: "国语", trackCount: 2 }, { name: "合成语种长名称", trackCount: 1 }], genres: [{ name: "合成风格", trackCount: 2 }] });
    try {
      for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await prepare(page, body, { language: "国语", genre: "合成风格", sort: "rating" });
        await page.locator(".music-mobile-focused-library-filter").click(); await frames(page);
        const dialog = page.getByRole("dialog", { name: "筛选歌曲", exact: true });
        assert.equal(await dialog.getByRole("button", { name: "返回全部歌曲", exact: true }).evaluate(node => document.activeElement === node), true);
        for (const [facet, label, tail] of [["歌手", artistName, "TAIL_A"], ["专辑", albumName, "TAIL_B"]]) {
          const choice = dialog.locator(`[data-facet='${facet}']`).getByRole("button", { name: label, exact: true });
          await target(choice, `${viewport.width}px ${facet} option`);
          assert.equal(await choice.evaluate((node, tail) => {
            const range = document.createRange(), text = node.firstChild, box = node.getBoundingClientRect();
            range.setStart(text, text.textContent.length - tail.length); range.setEnd(text, text.textContent.length);
            return [...range.getClientRects()].some(rect => rect.width > 0 && rect.height > 0 && rect.left >= box.left - 1 && rect.right <= box.right + 1
              && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1) && node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
          }, tail), true, `${facet} labels must retain their real nonzero suffix geometry`);
        }
        assert.equal(await dialog.locator(".music-mobile-facet-scroll button").evaluateAll(buttons => buttons.every(node => {
          const box = node.getBoundingClientRect(); return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth;
        })), true);
        const selected = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("album") === "A", body);
        try {
          await dialog.locator("[data-facet='专辑']").getByRole("button", { name: albumName, exact: true }).click();
          await requested(selected); selected.release(); await page.evaluate(() => __fixtureNavigation); await frames(page);
          const params = new URL(selected.url, base).searchParams;
          assert.equal(params.get("album"), "A"); assert.equal(params.get("language"), "国语"); assert.equal(params.get("genre"), "合成风格"); assert.equal(params.get("sort"), "rating");
          assert.deepEqual(await page.evaluate(() => { const s = __musicListFixture.state; return { album: s.albumId, language: s.language, genre: s.genre, sort: s.sort }; }),
            { album: "A", language: "国语", genre: "合成风格", sort: "rating" });
          assert.deepEqual(await playback(page, { queue: false }), { audio: true, current: true, position: 37.5, paused: false });
        } finally { selected.release(); }
        const reset = hold(url => url.pathname === "/api/music/tracks" && !["album", "artist", "language", "genre"].some(key => url.searchParams.has(key)), body);
        try {
          await dialog.getByRole("button", { name: "重置", exact: true }).click(); await requested(reset); reset.release();
          await page.evaluate(() => __fixtureNavigation); await frames(page);
          assert.deepEqual(await page.evaluate(() => { const s = __musicListFixture.state; return [s.artistId, s.albumId, s.language, s.genre, s.sort]; }), ["", "", "", "", "rating"]);
          await dialog.getByRole("button", { name: "返回全部歌曲", exact: true }).click(); await frames(page);
          assert.equal(await dialog.count(), 0);
          assert.equal(await page.locator(".music-mobile-focused-library-filter").evaluate(node => document.activeElement === node), true);
          assert.deepEqual(await playback(page, { queue: false }), { audio: true, current: true, position: 37.5, paused: false });
        } finally { reset.release(); }
      }
    } finally { await page.close(); }
  });
  for (const config of [
    { mode: "artists", name: "歌手排序", field: "artistSort", values: ["name", "count"], path: "/api/music/artists", query: "" },
    { mode: "albums", name: "专辑排序", field: "albumSort", values: ["year", "tracks"], path: "/api/music/albums", query: "" },
    { mode: "library", name: "音乐排序", field: "sort", values: ["rating", "title"], path: "/api/music/tracks", query: "Synthetic" }
  ]) await run(`native ${config.mode}${config.query ? " search" : ""} sort: 44px select dispatches its real request field`, async () => {
    const page = await newPage({ routeNavigation: true });
    try {
      await prepare(page, undefined, { mode: config.mode, query: config.query, searchOpen: Boolean(config.query), searchScope: config.query ? "songs" : config.mode });
      for (const [index, viewport] of [{ width: 320, height: 568 }, { width: 568, height: 320 }].entries()) {
        await page.setViewportSize(viewport); await frames(page);
        const select = page.getByRole("combobox", { name: config.name, exact: true }), value = config.values[index];
        await target(select, `${config.name} closed native select at ${viewport.width}px`);
        const request = hold(url => url.pathname === config.path && url.searchParams.get("sort") === value, data(2, 0, { hasMore: false, total: 2 }));
        try {
          await select.selectOption(value); await requested(request); request.release(); await page.evaluate(() => __fixtureNavigation); await frames(page);
          assert.equal(new URL(request.url, base).searchParams.get("sort"), value);
          if (config.query) assert.equal(new URL(request.url, base).searchParams.get("q"), config.query);
          assert.equal(await page.evaluate(field => __musicListFixture.state[field], config.field), value);
          assert.equal(await page.evaluate(() => __musicListFixture.state.query), config.query);
          assert.deepEqual(await playback(page), expected);
        } finally { request.release(); }
      }
    } finally { await page.close(); }
  });
  await run("search filter details: native keyboard/mouse disclosure and one real filter request preserve search playback", async () => {
    const page = await newPage({ routeNavigation: true });
    try {
      await prepare(page, undefined, { query: "Synthetic", searchOpen: true, searchScope: "songs" });
      for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await frames(page);
        const details = page.locator(".music-mobile-search-filter-menu"), summary = details.locator("summary");
        await target(summary, `native search filter summary at ${viewport.width}px`);
        await summary.focus(); await page.keyboard.press("Enter"); assert.equal(await details.getAttribute("open"), "");
        assert.deepEqual(await details.locator("button").allTextContents(), ["全部", "已收藏", "有歌词", "4 分以上", "无损"]);
        for (const button of await details.locator("button").all()) await target(button, `native search filter choice at ${viewport.width}px`);
        await summary.focus(); await page.keyboard.press("Space"); assert.equal(await details.getAttribute("open"), null);
        assert.equal(await summary.evaluate(node => document.activeElement === node), true);
        await summary.click(); assert.equal(await details.getAttribute("open"), "");
        await summary.click(); assert.equal(await details.getAttribute("open"), null);
        assert.deepEqual(await playback(page, { input: true }), { ...expected, input: true });
      }
      const start = requests.length, filtered = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("favorite") === "1", data(1, 0, { hasMore: false, total: 1 }));
      try {
        await page.locator(".music-mobile-search-filter-menu summary").click();
        await page.locator(".music-mobile-search-filter-menu").getByRole("button", { name: "已收藏", exact: true }).click();
        await requested(filtered); filtered.release();
        await page.waitForFunction(() => !__musicListFixture.state.loading && __musicListFixture.state.searchFavorite && __musicListFixture.state.data.tracks.length === 1);
        assert.equal(new URL(filtered.url, base).searchParams.get("q"), "Synthetic");
        assert.equal(requests.slice(start).filter(key => new URL(key, base).pathname === "/api/music/tracks").length, 1);
        assert.equal(await page.evaluate(() => __musicListFixture.state.query), "Synthetic");
        assert.deepEqual(await playback(page, { input: true }), { ...expected, input: true });
      } finally { filtered.release(); }
    } finally { await page.close(); }
  });
}

async function verifyAsyncMusicControlFocus() {
  const entries = [
    { id: "sort", mode: "library", query: "", path: "/api/music/tracks", value: "title", field: "sort", focus: ".music-mobile-focused-library-sort" },
    { id: "artists", mode: "artists", query: "", path: "/api/music/artists", value: "name", field: "artistSort", name: "歌手排序" },
    { id: "albums", mode: "albums", query: "", path: "/api/music/albums", value: "year", field: "albumSort", name: "专辑排序" },
    { id: "search-sort", mode: "library", query: "Synthetic", path: "/api/music/tracks", value: "title", field: "sort", name: "音乐排序" },
    { id: "quickfilter", mode: "library", query: "Synthetic", path: "/api/music/tracks", focus: ".music-mobile-search-filter-menu > summary" }
  ];
  const focusTarget = (page, entry) => entry.name ? page.getByRole("combobox", { name: entry.name, exact: true }) : page.locator(entry.focus);
  const setup = async (entry, { account = false, body = data(2, 0, { hasMore: false, total: 2 }) } = {}) => {
    const page = await newPage({ routeNavigation: true, ignoreAbort: true, width: 390 });
    if (account) await page.evaluate(async () => { const { setAccountOwner } = await import("/js/account-owner.js"); setAccountOwner(location.origin, "account:focusA"); });
    await page.evaluate(({ body, entry }) => {
      const f = __musicListFixture;
      window.__captureFocusRequests = true;
      window.__focusOwnerConfirmations = 0;
      window.addEventListener("fanhaoAccountOwnerConfirmed", event => {
        if (event.detail?.origin === location.origin) window.__focusOwnerConfirmations++;
      });
      f.seed(body, { mode: entry.mode, dashboard: false, query: entry.query, searchScope: entry.query ? "songs" : entry.mode,
        searchOpen: Boolean(entry.query), sort: "album", artistSort: "count", albumSort: "updated", favorite: false,
        searchFavorite: false, searchLyrics: false, searchMinRating: 0, searchQuality: "", artistId: "", albumId: "", genre: "", language: "",
        smartId: "", playlistId: "", libraryFiltersOpen: false, sortSheetOpen: false, current: body.tracks[0], playing: true, loading: false, loadingMore: false });
      f.audio().paused = false; f.audio().currentTime = 37.5;
      window.__asyncFocusSaved = { audio: f.audio(), current: f.state.current, queue: f.state.queue, input: document.querySelector(".music-mobile-search-input") };
      // Persistent host controls model a user's destination outside the routed module.
      const host = document.createElement("div"), away = document.createElement("button"), input = document.createElement("input");
      host.id = "focus-host"; away.id = "focus-away"; away.type = "button"; away.textContent = "另一个宿主操作";
      input.id = "focus-host-input"; input.setAttribute("aria-label", "宿主输入框"); host.append(away, input); document.body.prepend(host);
    }, { body, entry });
    await frames(page);
    return page;
  };
  const begin = async (page, entry, error = "", body = data(2, 0, { hasMore: false, total: 2 })) => {
    const gate = hold(url => url.origin === base && url.pathname === entry.path
      && (entry.id === "quickfilter" ? url.searchParams.get("favorite") === "1" && !url.searchParams.has("sort")
        : url.searchParams.get("sort") === entry.value), body, error);
    const trigger = focusTarget(page, entry); await trigger.evaluate(node => { window.__oldFocusControl = node; });
    if (entry.id === "sort") {
      await trigger.click();
      await page.getByRole("dialog", { name: "选择排序方式", exact: true }).getByRole("button", { name: "歌名", exact: true }).click();
    } else if (entry.id === "quickfilter") {
      await trigger.click();
      await page.locator(".music-mobile-search-filter-menu").getByRole("button", { name: "已收藏", exact: true }).click();
    } else {
      await trigger.focus(); await trigger.selectOption(entry.value);
    }
    await requested(gate);
    await page.evaluate(kind => { window.__pendingFocusTask = kind === "quickfilter" ? window.__fixtureFilterTask : window.__fixtureNavigation; }, entry.id);
    return gate;
  };
  const finish = async (page, gate, key = "__pendingFocusTask") => {
    gate.release(); await page.evaluate(key => window[key], key); await frames(page);
  };
  const assertPlayback = async (page, entry) => {
    assert.deepEqual(await page.evaluate(({ input, queue }) => {
      const f = __musicListFixture, saved = __asyncFocusSaved;
      return { audio: f.audio() === saved.audio, current: f.state.current === saved.current, position: f.audio().currentTime, paused: f.audio().paused,
        ...(queue ? { queue: f.state.queue === saved.queue } : {}),
        ...(input ? { input: saved.input.isConnected && document.querySelector(".music-mobile-search-input") === saved.input } : {}) };
    }, { input: entry.id === "quickfilter", queue: entry.id !== "sort" }),
    { audio: true, current: true, position: 37.5, paused: false, ...(entry.id !== "sort" ? { queue: true } : {}), ...(entry.id === "quickfilter" ? { input: true } : {}) });
  };
  for (const entry of entries) for (const failure of [false, true]) await run(`async control ${entry.id}: ${failure ? "failure" : "success"} focuses the replacement trigger`, async () => {
    const page = await setup(entry); let gate;
    try {
      gate = await begin(page, entry, failure ? "controlled focus error" : "");
      await finish(page, gate);
      assert.equal(await page.evaluate(() => __oldFocusControl.isConnected), false, "the assertion must observe a replacement after the real request/render path");
      assert.equal(await focusTarget(page, entry).evaluate(node => document.activeElement === node), true);
      if (!failure) assert(await page.evaluate(() => __focusOwnerConfirmations > 0), "successful focus recovery must survive real same-owner API confirmation events");
      assert.equal(await page.evaluate(() => __musicListFixture.state.query), entry.query);
      if (entry.id === "quickfilter") assert.equal(await page.evaluate(() => __musicListFixture.state.searchFavorite), true);
      else assert.equal(await page.evaluate(field => __musicListFixture.state[field], entry.field), entry.value);
      if (failure) assert.match(await page.evaluate(() => __musicListFixture.state.status), /controlled focus error/);
      await assertPlayback(page, entry);
    } finally { gate?.release(); await page.close(); }
  });
  for (const failure of [false, true]) await run(`async control comprehensive clear: ${failure ? "failure" : "success"} returns focus to the retained input`, async () => {
    const entry = { ...entries.find(entry => entry.id === "quickfilter"), query: "合成" };
    const body = data(3, 0, { hasMore: false, total: 3,
      tracks: [1, 2, 3].map(index => track(index, { title: `合成歌曲${index}`, favorite: index === 1 })) });
    const page = await setup(entry, { body }); let favorite, clear;
    try {
      favorite = await begin(page, entry, "", { ...body, tracks: [body.tracks[0]], total: 1 });
      await finish(page, favorite);
      assert.equal(await page.evaluate(() => __musicListFixture.state.searchFavorite), true);
      assert(await page.evaluate(() => __focusOwnerConfirmations > 0), "the prerequisite favorite request must use real owner confirmation");
      await page.locator(".music-mobile-search-scopes").getByRole("button", { name: "综合", exact: true }).click();
      await page.waitForFunction(() => __musicListFixture.state.searchScope === "all" && !__musicListFixture.state.lyricSearch.loading);
      const notice = page.locator(".music-mobile-search-filter-notice");
      assert.equal(await notice.locator("span").textContent(), "歌曲筛选：已收藏");
      assert.equal(await page.locator(".music-mobile-search-filter-menu").count(), 0, "comprehensive search has no song-menu summary to receive focus");
      await page.evaluate(() => { window.__focusOwnerConfirmations = 0; });
      clear = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("q") === "合成" && !url.searchParams.has("favorite"), body,
        failure ? "controlled comprehensive clear error" : "");
      const trigger = notice.getByRole("button", { name: "清除歌曲筛选", exact: true });
      await trigger.evaluate(node => { window.__clearFocusOrigin = node; });
      await trigger.focus(); await page.keyboard.press("Enter"); await requested(clear);
      await page.evaluate(() => { window.__pendingFocusTask = __fixtureFilterTask; });
      await finish(page, clear);
      const params = new URL(clear.url, base).searchParams;
      assert.equal(params.get("q"), "合成");
      for (const key of ["favorite", "lyrics", "minRating", "quality"]) assert.equal(params.has(key), false);
      assert.deepEqual(await page.evaluate(() => { const s = __musicListFixture.state; return {
        query: s.query, scope: s.searchScope, filters: [s.searchFavorite, s.searchLyrics, s.searchMinRating, s.searchQuality],
        oldConnected: __clearFocusOrigin.isConnected
      }; }), { query: "合成", scope: "all", filters: [false, false, 0, ""], oldConnected: false });
      assert.deepEqual(await page.locator(".music-mobile-search-input").evaluate(node => ({
        same: node === __asyncFocusSaved.input, focused: document.activeElement === node, value: node.value
      })), { same: true, focused: true, value: "合成" });
      assert.equal(await notice.count(), 0);
      if (failure) assert.match(await page.evaluate(() => __musicListFixture.state.status), /controlled comprehensive clear error/);
      else assert(await page.evaluate(() => __focusOwnerConfirmations > 0), "clear focus recovery must survive its real same-owner confirmation events");
      await assertPlayback(page, entry);
    } finally { favorite?.release(); clear?.release(); await page.close(); }
  });
  for (const intent of ["click", "tab then body", "search input"]) await run(`async control user ${intent}: a pending reply cannot reclaim focus`, async () => {
    const entry = entries.find(entry => entry.id === (intent === "click" ? "sort" : intent === "search input" ? "quickfilter" : "artists"));
    const page = await setup(entry); let gate;
    try {
      gate = await begin(page, entry);
      if (intent === "click") await page.locator("#focus-away").click();
      if (intent === "tab then body") {
        await page.locator("#focus-away").focus(); await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.id), "focus-host-input");
        await page.evaluate(() => document.activeElement.blur());
        assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
      }
      if (intent === "search input") {
        const input = page.locator(".music-mobile-search-input");
        await input.click(); await input.fill("Synthetic 正在编辑的输入");
        await input.evaluate(node => node.setSelectionRange(3, 8, "backward"));
      }
      await finish(page, gate);
      if (intent === "click") assert.equal(await page.evaluate(() => document.activeElement.id), "focus-away");
      if (intent === "tab then body") assert.equal(await page.evaluate(() => document.activeElement === document.body), true, "body after an intentional Tab/blur does not restore the old intent");
      if (intent === "search input") assert.deepEqual(await page.locator(".music-mobile-search-input").evaluate(node => ({
        same: node === __asyncFocusSaved.input, focused: node === document.activeElement, value: node.value,
        start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection
      })), { same: true, focused: true, value: "Synthetic 正在编辑的输入", start: 3, end: 8, direction: "backward" });
      await assertPlayback(page, entry);
    } finally { gate?.release(); await page.close(); }
  });
  for (const failure of [false, true]) await run(`async control newer sort wins before old filter ${failure ? "failure" : "success"}`, async () => {
    const oldEntry = entries.find(entry => entry.id === "quickfilter"), nextEntry = entries.find(entry => entry.id === "search-sort");
    const page = await setup(oldEntry); let old, latest;
    try {
      old = await begin(page, oldEntry, failure ? "obsolete focus error" : "");
      await page.evaluate(() => { window.__oldFilterFocusTask = __pendingFocusTask; });
      latest = await begin(page, nextEntry);
      await finish(page, latest);
      assert.equal(await focusTarget(page, nextEntry).evaluate(node => document.activeElement === node), true);
      await finish(page, old, "__oldFilterFocusTask");
      assert.equal(await focusTarget(page, nextEntry).evaluate(node => document.activeElement === node), true, "the retired summary must not steal the newer select's focus");
      assert.equal(await page.evaluate(() => __musicListFixture.state.sort), "title");
      await assertPlayback(page, nextEntry);
    } finally { old?.release(); latest?.release(); await page.close(); }
  });
  for (const retirement of ["source", "account round trip", "leave"]) await run(`async control ${retirement}: retired replies cannot focus the old route`, async () => {
    const entry = entries.find(entry => entry.id === (retirement === "source" ? "sort" : retirement === "leave" ? "albums" : "quickfilter"));
    const page = await setup(entry, { account: retirement === "account round trip" }); let gate;
    try {
      gate = await begin(page, entry);
      await page.evaluate(() => document.activeElement?.blur());
      if (retirement === "source") await page.evaluate(() => { __fixtureActiveUrl = __fixtureAlternateUrl; });
      if (retirement === "leave") await page.evaluate(() => __fixtureLeave());
      if (retirement === "account round trip") {
        assert.equal(await page.evaluate(async () => {
          const { captureAccountOwner, setAccountOwner } = await import("/js/account-owner.js"), old = captureAccountOwner(location.origin);
          setAccountOwner(location.origin, "account:focusB"); setAccountOwner(location.origin, "account:focusA");
          const next = captureAccountOwner(location.origin); return old.owner === next.owner && next.revision > old.revision;
        }), true);
      }
      await finish(page, gate);
      assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
      assert.deepEqual(await page.evaluate(() => ({ audio: __musicListFixture.audio() === __asyncFocusSaved.audio,
        current: __musicListFixture.state.current === __asyncFocusSaved.current, position: __musicListFixture.audio().currentTime })),
      { audio: true, current: true, position: 37.5 });
    } finally { gate?.release(); await page.close(); }
  });
}

async function verifyMusicTrackWrites() {
  const owner = "account:writeA";
  const setup = async ({ ignoreAbort = false, lyrics = false, tracks = 2, width = 390, touch = false, metadata = null } = {}) => {
    const fixture = createTrackWriteFixture(); trackWriteFixture = fixture;
    fixture.trackIds = Array.from({ length: tracks }, (_, index) => `T${index + 1}`);
    if (metadata) fixture.patch(base, owner, metadata);
    if (lyrics) fixture.lyrics = { lines: [{ timeMs: 0, text: "合成歌词第一行" }, { timeMs: 30000, text: "合成歌词第二行" }], raw: "[00:00]合成歌词第一行\n[00:30]合成歌词第二行" };
    const page = await newPage({ routeNavigation: true, ignoreAbort, width, touch });
    await page.evaluate(async ({ sourceA, sourceB, owner }) => {
      const { setAccountOwner } = await import("/js/account-owner.js");
      setAccountOwner(sourceA, owner); setAccountOwner(sourceB, owner);
      window.__trackWriteTasks = []; window.__captureTrackWrites = true; window.__writeConfirmations = 0;
      window.addEventListener("fanhaoAccountOwnerConfirmed", () => { __writeConfirmations++; });
      await __fixtureRoute({ mode: "library", dashboard: "0" });
      __musicListFixture.state.resumeQueue = true;
    }, { sourceA: base, sourceB: alternateBase, owner });
    await page.locator('.music-mobile-track[data-track-id="T1"] .music-mobile-track-text').click();
    await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.state.loading && !__musicListFixture.audio().paused);
    await page.evaluate(() => {
      const f = __musicListFixture; f.audio().currentTime = 37.5;
      window.__writePlayback = { audio: f.audio(), id: f.state.current.id, title: f.state.current.title, positionMs: f.state.current.positionMs };
      window.__writeConfirmations = 0;
    });
    const playReads = [];
    page.on("request", request => { if (request.method() === "GET" && /^\/api\/music\/tracks\/T\d+$/.test(new URL(request.url()).pathname)) playReads.push(request.url()); });
    return { page, fixture, playReads };
  };
  const drain = async page => {
    await page.evaluate(async () => { let count = 0; while (count < __trackWriteTasks.length) { const batch = __trackWriteTasks.slice(count); count += batch.length; await Promise.all(batch); } });
    await frames(page);
  };
  const finish = async (page, plan, { all = true } = {}) => {
    plan.commit(); await bounded(plan.committed);
    assert.equal(plan.record.transportClosedEarly, false, "an accepted synthetic POST must retain its response transport");
    plan.respond(); await bounded(plan.completed);
    if (all) await bounded(drain(page), "real track write task did not settle"); else await frames(page);
    assert.equal(plan.record.transportClosedEarly, false, "route and account changes cannot abort an already accepted POST");
  };
  const cleanup = async ({ page, fixture }) => {
    fixture.release();
    try { await bounded(drain(page), "track write cleanup did not settle"); }
    finally { await page.close(); trackWriteFixture = null; }
  };
  const surface = async page => {
    await page.evaluate(() => {
      const f = __musicListFixture;
      f.state.fullscreen = false; f.state.playbackSheetOpen = false;
      f.state.trackActionId = ""; f.state.queueOpen = false; f.render();
    });
  };
  const openSettings = async (page, { panel = null, keyboard = false } = {}) => {
    if (!(await page.locator(".music-mobile-full-player").count())) await page.locator(".music-mobile-mini-text").click();
    const sheet = page.getByRole("dialog", { name: "播放设置", exact: true });
    if (panel) await page.getByRole("button", { name: `切换到${panel === "lyrics" ? "歌词" : "封面"}`, exact: true }).click();
    if (!(await sheet.count())) {
      const trigger = page.locator(".music-mobile-full-settings");
      if (keyboard) { await trigger.focus(); await page.keyboard.press("Enter"); } else await trigger.click();
    }
    await sheet.waitFor({ state: "visible" }); await frames(page); return sheet;
  };
  const favorite = async (page, kind = "row") => {
    await surface(page);
    if (kind === "player") await page.locator(".music-mobile-mini-text").click();
    if (kind === "more") {
      await page.locator('.music-mobile-track[data-track-id="T1"] .track-more').click();
      await page.locator(".music-mobile-track-actions-sheet").getByRole("button", { name: /^(收藏歌曲|取消收藏)$/ }).click();
    } else await page.locator(kind === "player" ? ".music-mobile-full-quick-actions .favorite" : '.music-mobile-track[data-track-id="T1"] .track-favorite').click();
  };
  const rating = async (page, value = 5) => {
    await openSettings(page);
    await page.locator(".music-mobile-rating").getByRole("button", { name: `设为 ${value} 星`, exact: true }).click();
  };
  const snapshot = page => page.evaluate(() => {
    const f = __musicListFixture, pick = item => item && ({ id: item.id, title: item.title, positionMs: item.positionMs, favorite: Boolean(item.favorite), rating: Number(item.rating || 0) });
    return { current: pick(f.state.current), list: f.state.data.tracks.map(pick), queue: f.state.queue.map(pick), status: f.state.status,
      last: JSON.parse(localStorage.getItem("fanhao.android.music.lastTrack") || "null"),
      savedQueue: JSON.parse(localStorage.getItem("fanhao.android.music.playbackQueue") || "null"),
      playbackSource: f.playbackSource(), activeSource: __fixtureActiveUrl };
  });
  const assertPlayback = async ({ page, playReads }, { extraReads = 0 } = {}) => {
    assert.deepEqual(await page.evaluate(() => {
      const f = __musicListFixture, saved = __writePlayback;
      return { audio: f.audio() === saved.audio, id: f.state.current.id === saved.id, title: f.state.current.title === saved.title,
        positionMs: f.state.current.positionMs === saved.positionMs, time: f.audio().currentTime, paused: f.audio().paused };
    }), { audio: true, id: true, title: true, positionMs: true, time: 37.5, paused: false });
    assert.equal(playReads.length, extraReads, "writes and their child buttons must not issue playback GETs");
  };
  const assertFields = async (page, { favorite = false, rating = 0, listFavorite = favorite, listRating = rating,
    queueFavorite = listFavorite, queueRating = listRating, savedFavorite = favorite, savedRating = rating } = {}) => {
    const result = await snapshot(page);
    assert.deepEqual([result.current.favorite, result.current.rating], [favorite, rating]);
    const listed = result.list.find(item => item.id === "T1"), queued = result.queue.find(item => item.id === "T1");
    if (listed) assert.deepEqual([listed.favorite, listed.rating], [listFavorite, listRating]);
    if (queued) assert.deepEqual([queued.favorite, queued.rating], [queueFavorite, queueRating]);
    assert.equal(result.last.activeUrl, result.playbackSource, "last-track storage belongs to playback source, including while browsing another source");
    assert.deepEqual([result.last.track.favorite, result.last.track.rating], [favorite, rating]);
    assert.equal(result.savedQueue.activeUrl, result.playbackSource);
    const saved = result.savedQueue.queue.find(item => item.id === "T1");
    assert.deepEqual([saved.favorite, saved.rating], [savedFavorite, savedRating]);
    const row = page.locator('.music-mobile-track[data-track-id="T1"]');
    if (await row.count()) {
      assert.equal(await row.locator(".track-favorite").getAttribute("aria-label"), listFavorite ? "取消收藏" : "收藏");
      const meta = await row.locator(".music-mobile-track-text > small").textContent();
      if (listRating) assert(meta.includes("★".repeat(listRating) + "☆".repeat(5 - listRating)));
    }
    const stars = page.locator(".music-mobile-rating");
    if (await stars.count()) assert.equal(await stars.getAttribute("aria-label"), `评分：${rating || "未评分"}`);
  };
  const browse = async (page, source, params = {}) => {
    await page.evaluate(async ({ source, params }) => {
      __fixtureActiveUrl = source;
      __musicListFixture.state.fullscreen = false; __musicListFixture.state.playbackSheetOpen = false;
      await __fixtureRoute({ mode: "library", dashboard: "0", ...params });
    }, { source, params });
    await frames(page);
  };
  for (const field of ["favorite", "rating"]) await run(`track writes: current ${field} failure remains retryable and success persists`, async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const failed = fixture.plan(field, { error: `controlled ${field} error` });
      await (field === "favorite" ? favorite(page) : rating(page)); const accepted = await bounded(failed.accepted);
      assert.equal(accepted.method, "POST"); assert.equal(accepted.owner, owner);
      assert.deepEqual(accepted.body, { [field]: field === "favorite" ? true : 5 });
      await finish(page, failed); assert.equal(accepted.committed, false);
      await assertFields(page); assert.match((await snapshot(page)).status, new RegExp(`controlled ${field} error`));
      const alert = page.getByRole("alert");
      assert.equal(await alert.isVisible(), true); assert.match(await alert.textContent(), /未能确认.*可重试/);
      const retry = fixture.plan(field);
      await (field === "favorite" ? favorite(page) : rating(page)); await bounded(retry.accepted);
      assert.deepEqual(retry.record.body, accepted.body, "retry sends the desired value rather than flipping a failed favorite intent");
      await finish(page, retry);
      await assertFields(page, field === "favorite" ? { favorite: true } : { rating: 5 });
      assert.doesNotMatch((await snapshot(page)).status, new RegExp(`controlled ${field} error`));
      assert.equal(await alert.count(), 0);
      assert.equal(fixture.get(base, owner)[field], field === "favorite" ? true : 5);
      assert(await page.evaluate(() => __writeConfirmations > 0), "real same-owner response confirmation must not retire a normal write");
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  for (const field of ["favorite", "rating"]) await run(`track writes: ${field} lane sends one inflight and only the latest desired intent`, async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const first = fixture.plan(field), latest = fixture.plan(field);
      await (field === "favorite" ? favorite(page) : rating(page, 2)); await bounded(first.accepted);
      await (field === "favorite" ? favorite(page) : rating(page, 3));
      if (field === "rating") await rating(page, 5);
      await frames(page); assert.equal(fixture.writes.length, 1, "pending same-field intents must not start a parallel POST");
      const pendingValue = (await snapshot(page)).current[field];
      await finish(page, first, { all: false }); await bounded(latest.accepted);
      assert.equal((await snapshot(page)).current[field], pendingValue, "an interim confirmation must not cover the newer pending intent");
      assert.deepEqual(latest.record.body, { [field]: field === "favorite" ? false : 5 });
      await finish(page, latest);
      await assertFields(page, field === "favorite" ? {} : { rating: 5 });
      assert.equal(fixture.get(base, owner)[field], field === "favorite" ? false : 5);
      assert.equal(fixture.writes.length, 2); await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  for (const firstField of ["favorite", "rating"]) await run(`track writes: delayed ${firstField} full DTO cannot overwrite the other confirmed field`, async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const nextField = firstField === "favorite" ? "rating" : "favorite", first = fixture.plan(firstField), next = fixture.plan(nextField);
      await (firstField === "favorite" ? favorite(page) : rating(page)); await bounded(first.accepted);
      first.commit(); await bounded(first.committed);
      await (nextField === "favorite" ? favorite(page) : rating(page)); await bounded(next.accepted);
      await finish(page, next, { all: false });
      first.respond(); await bounded(first.completed); await drain(page);
      assert.equal(fixture.writes.length, 2); await assertFields(page, { favorite: true, rating: 5 });
      assert.equal(fixture.get(base, owner).favorite, true); assert.equal(fixture.get(base, owner).rating, 5);
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  await run("track writes: latest rating failure restores its interim committed value and remains retryable", async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const first = fixture.plan("rating"), latest = fixture.plan("rating", { error: "latest rating write failed" });
      await rating(page, 1); await bounded(first.accepted); await rating(page, 5);
      const pendingValue = (await snapshot(page)).current.rating;
      await finish(page, first, { all: false }); await bounded(latest.accepted);
      assert.equal((await snapshot(page)).current.rating, pendingValue);
      assert.equal(fixture.get(base, owner).rating, 1);
      await finish(page, latest);
      assert.equal(latest.record.committed, false); await assertFields(page, { rating: 1 });
      assert.match((await snapshot(page)).status, /latest rating write failed/);
      assert.match(await page.getByRole("alert").textContent(), /latest rating write failed/);
      const retry = fixture.plan("rating"); await rating(page, 5); await bounded(retry.accepted);
      assert.deepEqual(retry.record.body, { rating: 5 }); await finish(page, retry);
      await assertFields(page, { rating: 5 }); assert.equal(fixture.get(base, owner).rating, 5);
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  for (const returnToA of [false, true]) for (const failure of [false, true]) await run(`track writes: source A→B${returnToA ? "→A" : ""} late ${failure ? "failure" : "success"} respects playback and list provenance`, async () => {
    const context = await setup({ ignoreAbort: returnToA }), { page, fixture } = context;
    const field = returnToA ? "rating" : "favorite";
    try {
      const old = fixture.plan(field, { error: failure ? "obsolete source error" : "" });
      await (field === "favorite" ? favorite(page) : rating(page)); await bounded(old.accepted);
      await browse(page, alternateBase);
      if (returnToA) {
        fixture.patch(base, owner, { title: "A 返回后的新列表标题", positionMs: 98765 });
        await browse(page, base);
      }
      assert.equal(old.record.transportClosedEarly, false, "accepted writes are not cancelled by source navigation");
      await finish(page, old);
      const value = !failure && field === "favorite", score = !failure && field === "rating" ? 5 : 0;
      await assertFields(page, { favorite: value, rating: score, listFavorite: returnToA ? value : false, listRating: returnToA ? score : 0 });
      const result = await snapshot(page);
      assert.equal(result.list[0].title, returnToA ? "A 返回后的新列表标题" : fixture.get(alternateBase, owner).title);
      assert.equal(result.last.track.title, result.current.title); assert.equal(result.last.track.positionMs, 12345);
      assert.equal(fixture.get(base, owner)[field], failure ? (field === "favorite" ? false : 0) : (field === "favorite" ? true : 5));
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  await run("track writes: returning to A with a newer favorite intent supersedes its old receipt", async () => {
    const context = await setup({ ignoreAbort: true }), { page, fixture } = context;
    try {
      const old = fixture.plan("favorite"), latest = fixture.plan("favorite");
      await favorite(page); await bounded(old.accepted); await browse(page, alternateBase); await browse(page, base);
      await favorite(page); await frames(page); assert.equal(fixture.writes.length, 1);
      await finish(page, old, { all: false }); await bounded(latest.accepted);
      assert.deepEqual(latest.record.body, { favorite: false });
      assert.equal((await snapshot(page)).current.favorite, false, "an old receipt cannot flash over a newer desired favorite value");
      await finish(page, latest); await assertFields(page); assert.equal(fixture.get(base, owner).favorite, false);
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  for (const failure of [false, true]) await run(`track writes: account A→B→A retires old revisions without splitting the physical lane after ${failure ? "failure" : "success"}`, async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const old = fixture.plan("rating", { error: failure ? "obsolete account error" : "" }), latest = fixture.plan("rating");
      await rating(page, 2); await bounded(old.accepted); await rating(page, 3); // This old-revision pending 3 must never be sent.
      assert.equal(await page.evaluate(async () => {
        const { captureAccountOwner, setAccountOwner } = await import("/js/account-owner.js"), before = captureAccountOwner(location.origin);
        setAccountOwner(location.origin, "account:writeB"); setAccountOwner(location.origin, "account:writeA");
        const after = captureAccountOwner(location.origin); return before.owner === after.owner && after.revision > before.revision;
      }), true);
      await browse(page, base);
      await page.locator('.music-mobile-track[data-track-id="T1"] .music-mobile-track-text').click();
      await page.waitForFunction(() => !__musicListFixture.state.loading && !__musicListFixture.audio().paused);
      await page.evaluate(() => { __musicListFixture.audio().currentTime = 37.5; });
      await rating(page, 5); await frames(page);
      const beforeOldReply = await snapshot(page);
      assert.equal(fixture.writes.length, 1, "a new account revision shares the existing physical lane until its accepted POST settles");
      await finish(page, old, { all: false }); await bounded(latest.accepted);
      const afterOldReply = await snapshot(page);
      assert.equal(afterOldReply.current.rating, beforeOldReply.current.rating, "old account revision must not apply even after logical owner returns");
      assert.doesNotMatch(afterOldReply.status, /obsolete account|账号已切换/);
      assert.deepEqual(latest.record.body, { rating: 5 }, "discard unsent 3 from the retired account revision");
      assert.equal(latest.record.owner, owner);
      await finish(page, latest); await assertFields(page, { rating: 5 }); assert.equal(fixture.writes.length, 2);
      assert.doesNotMatch((await snapshot(page)).status, /obsolete account|账号已切换/); await assertPlayback(context, { extraReads: 1 });
    } finally { await cleanup(context); }
  });
  for (const leave of [false, true]) for (const failure of [false, true]) await run(`track writes: same-source ${leave ? "deactivate" : "route"} keeps accepted ${failure ? "failure" : "success"} scoped without reviving an old page`, async () => {
    const context = await setup(), { page, fixture } = context;
    const field = leave ? "rating" : "favorite";
    try {
      const old = fixture.plan(field, { error: failure ? "retired page write error" : "" });
      await (field === "favorite" ? favorite(page) : rating(page)); await bounded(old.accepted);
      if (leave) await page.evaluate(() => { __fixtureLeave(); document.getElementById("viewContent").replaceChildren(Object.assign(document.createElement("p"), { id: "write-host", textContent: "离开音乐后的页面" })); });
      else {
        await page.locator('.music-mobile-track[data-track-id="T2"] .music-mobile-track-text').click();
        await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.state.loading && !__musicListFixture.audio().paused);
        await page.evaluate(() => {
          const f = __musicListFixture; f.audio().currentTime = 37.5;
          Object.assign(__writePlayback, { id: f.state.current.id, title: f.state.current.title, positionMs: f.state.current.positionMs });
        });
        await browse(page, base, { sort: "title" });
      }
      await page.evaluate(() => { window.__writeShellCount = __shellCalls.length; });
      assert.equal(old.record.transportClosedEarly, false);
      await finish(page, old);
      await assertFields(page, { rating: leave && !failure ? 5 : 0, listFavorite: !leave && !failure,
        savedFavorite: !leave && !failure });
      if (leave) {
        assert.equal(await page.locator("#write-host").textContent(), "离开音乐后的页面");
        assert.equal(await page.evaluate(() => __shellCalls.length === __writeShellCount), true, "inactive write completion must not render the old music shell");
      } else assert.equal(await page.evaluate(() => __musicListFixture.state.sort), "title");
      assert.equal(fixture.get(base, owner)[field], failure ? (field === "favorite" ? false : 0) : (field === "favorite" ? true : 5));
      await assertPlayback(context, { extraReads: leave ? 0 : 1 });
    } finally { await cleanup(context); }
  });
  await run("track writes: late real list and playback hydration GETs preserve confirmed fields", async () => {
    for (const kind of ["list", "hydration"]) {
      const context = await setup(), { page, fixture } = context;
      try {
        const read = fixture.read(url => kind === "list" ? url.pathname === "/api/music/tracks" : url.pathname === "/api/music/tracks/T1");
        await page.evaluate(kind => { window.__lateWriteRead = kind === "list" ? __fixtureRoute({ mode: "library", dashboard: "0" }) : __musicListFixture.hydrate("T1"); }, kind);
        await bounded(read.accepted);
        const write = fixture.plan("favorite"); await favorite(page); await bounded(write.accepted); await finish(page, write);
        read.release(); await bounded(read.completed); await page.evaluate(() => __lateWriteRead); await frames(page);
        await assertFields(page, { favorite: true }); await assertPlayback(context, { extraReads: kind === "hydration" ? 1 : 0 });
      } finally { await cleanup(context); }
    }
  });
  await run("track writes: A playback and B same-id row More and player controls write to their own sources", async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      await browse(page, alternateBase);
      const row = fixture.plan("favorite"), player = fixture.plan("favorite");
      await favorite(page, "row"); await bounded(row.accepted);
      await favorite(page, "player"); await bounded(player.accepted);
      assert.equal(fixture.writes.length, 2, "same ids on different sources use independent physical lanes");
      assert.equal(row.record.source, alternateBase); assert.equal(player.record.source, base);
      assert.deepEqual(row.record.body, { favorite: true }); assert.deepEqual(player.record.body, { favorite: true });
      await finish(page, player, { all: false });
      assert.equal(fixture.get(base, owner).favorite, true); assert.equal(fixture.get(alternateBase, owner).favorite, false);
      await finish(page, row); await assertFields(page, { favorite: true, listFavorite: true });
      const more = fixture.plan("favorite"); await favorite(page, "more"); await bounded(more.accepted);
      assert.equal(more.record.source, alternateBase); assert.deepEqual(more.record.body, { favorite: false });
      await finish(page, more); await assertFields(page, { favorite: true, listFavorite: false });
      assert.equal(fixture.get(base, owner).favorite, true); assert.equal(fixture.get(alternateBase, owner).favorite, false);
      await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  const settingsTrigger = page => page.locator(".music-mobile-full-settings");
  const settingsClose = sheet => sheet.getByRole("button", { name: "关闭播放设置", exact: true });
  const centerHit = async (locator, { touch = true } = {}) => {
    await locator.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
    await frames(locator.page());
    return locator.evaluate((node, touch) => {
      const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return (!touch || (box.width >= 44 && box.height >= 44)) && box.left >= 0 && box.right <= innerWidth
        && box.top >= 0 && box.bottom <= innerHeight && (hit === node || node.contains(hit));
    }, touch);
  };
  const assertSettingsClosedFocus = async page => {
    await page.getByRole("dialog", { name: "播放设置", exact: true }).waitFor({ state: "detached" }); await frames(page);
    assert.equal(await page.locator(".music-mobile-full-player").count(), 1, "closing settings retains the full player");
    assert.equal(await settingsTrigger(page).evaluate(node => document.activeElement === node), true, "the connected settings entry receives return focus");
  };
  await run("playback settings: cover and lyrics entry and scrollable controls fit three mobile viewports", async () => {
    const context = await setup({ lyrics: true }), { page } = context;
    try {
      await page.evaluate(() => { window.__settingsQueue = __musicListFixture.state.queue; });
      for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) for (const panel of ["cover", "lyrics"]) {
        await page.setViewportSize(viewport);
        if (!(await page.locator(".music-mobile-full-player").count())) await page.locator(".music-mobile-mini-text").click();
        await page.getByRole("button", { name: `切换到${panel === "lyrics" ? "歌词" : "封面"}`, exact: true }).click();
        const topControls = page.locator(".music-mobile-full-top button");
        assert.equal(await settingsTrigger(page).evaluate(node => {
          const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), box = node.getBoundingClientRect(); let text;
          while ((text = walker.nextNode())) if (text.textContent.trim() === "播放设置") {
            const range = document.createRange(); range.selectNodeContents(text); const rect = range.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.left >= box.left && rect.right <= box.right;
          }
          return false;
        }), true, "settings entry has rendered visible text, including beside an icon");
        assert.equal(await settingsTrigger(page).getAttribute("aria-haspopup"), "dialog");
        const boxes = await topControls.evaluateAll(nodes => nodes.map(node => { const b = node.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; }));
        assert(boxes.every(box => box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= viewport.width));
        assert(boxes.every((box, index) => boxes.slice(index + 1).every(other => Math.min(box.right, other.right) <= Math.max(box.left, other.left)
          || Math.min(box.bottom, other.bottom) <= Math.max(box.top, other.top))), "new entry and existing More/back controls do not overlap");
        assert.equal(await centerHit(settingsTrigger(page)), true);
        const sheet = await openSettings(page);
        assert.equal(await sheet.getByText((await snapshot(page)).current.title, { exact: true }).count(), 1);
        assert.equal(await settingsClose(sheet).evaluate(node => document.activeElement === node), true);
        assert.equal(await sheet.locator(".music-mobile-rating button").count(), 5);
        const stars = await sheet.locator(".music-mobile-rating button").evaluateAll(nodes => nodes.map(node => { const b = node.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; }));
        assert(stars.every((box, index) => index === 0 || box.left >= stars[index - 1].right), "the five stars form a separate nonoverlapping row");
        assert.deepEqual(await sheet.evaluate(node => {
          const body = node.querySelector(".music-mobile-playback-settings-body"), rating = node.querySelector(".music-mobile-playback-rating");
          const visible = parent => [...parent.children].filter(child => getComputedStyle(child).display !== "none").map(child => child.getBoundingClientRect());
          const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
          const noOverlap = boxes => boxes.every((box, index) => boxes.slice(index + 1).every(other => !overlap(box, other)));
          const bounds = rating.getBoundingClientRect(), children = visible(rating), speed = node.querySelector(".music-mobile-speed").getBoundingClientRect();
          return { rows: noOverlap(visible(body)), ratingChildren: noOverlap(children),
            contained: children.every(box => box.left >= bounds.left - 1 && box.right <= bounds.right + 1 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1),
            speedClear: !overlap(bounds, speed) && children.every(box => !overlap(box, speed)) };
        }), { rows: true, ratingChildren: true, contained: true, speedClear: true }, `${viewport.width}×${viewport.height}: rating label/stars/hint fit their row and do not overlap adjacent controls`);
        assert.equal(await sheet.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth), true);
        for (const control of await sheet.locator('button,select,input[type="range"]').all()) assert.equal(await centerHit(control), true, `${viewport.width}×${viewport.height}: every settings control is a reachable 44px target`);
        await sheet.locator(".music-mobile-playback-settings-body").evaluate(node => { node.scrollTop = node.scrollHeight; });
        assert.equal(await centerHit(settingsClose(sheet)), true, "completion stays reachable after reading the scroll body");
        await settingsClose(sheet).click(); await assertSettingsClosedFocus(page);
        assert.equal(await page.evaluate(() => __musicListFixture.state.queue === __settingsQueue), true); await assertPlayback(context);
      }
    } finally { await cleanup(context); }
  });
  await run("playback settings: real Tab cycle and Escape keep focus in the active dialog", async () => {
    const context = await setup(), { page } = context;
    try {
      const sheet = await openSettings(page, { keyboard: true });
      const close = settingsClose(sheet);
      assert.equal(await close.evaluate(node => document.activeElement === node), true, "initial settings focus belongs to its connected close control");
      const focusable = sheet.locator('button:not([disabled]),select:not([disabled]),input:not([disabled])');
      const count = await focusable.count(); assert(count >= 8);
      await page.keyboard.press("Shift+Tab");
      assert.equal(await focusable.last().evaluate(node => document.activeElement === node), true);
      await page.keyboard.press("Tab"); assert.equal(await close.evaluate(node => document.activeElement === node), true);
      for (let index = 0; index < count; index++) {
        await page.keyboard.press("Tab");
        assert.equal(await sheet.evaluate(node => node.contains(document.activeElement)), true, "Tab must not escape behind the settings dialog");
      }
      assert.equal(await close.evaluate(node => document.activeElement === node), true);
      await page.keyboard.press("Escape"); await assertSettingsClosedFocus(page); await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  await run("playback settings: completion backdrop and Back close one layer and return focus", async () => {
    const context = await setup(), { page } = context;
    try {
      for (const method of ["completion", "backdrop", "Back"]) {
        const sheet = await openSettings(page);
        if (method === "completion") {
          await settingsClose(sheet).evaluate(node => { window.__retiredSettingsClose = node; });
          await sheet.locator(".music-mobile-rating button").first().evaluate(node => { window.__retiredSettingsRating = node; });
          await settingsClose(sheet).click();
        }
        else if (method === "Back") assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
        else {
          await sheet.evaluate(node => { window.__newSettingsSheet = node; });
          assert.equal(await page.evaluate(() => {
            const count = __trackWriteTasks.length; __retiredSettingsClose.click(); __retiredSettingsRating.click();
            return __newSettingsSheet.isConnected && __musicListFixture.state.playbackSheetOpen && __trackWriteTasks.length === count;
          }), true, "retired close and rating controls cannot act on a replacement sheet");
          const point = await sheet.evaluate(node => ({ x: innerWidth / 2, y: Math.max(1, node.getBoundingClientRect().top / 2) }));
          assert.equal(await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.classList.contains("music-mobile-sheet-backdrop"), point), true);
          await page.mouse.click(point.x, point.y);
        }
        await assertSettingsClosedFocus(page); await assertPlayback(context);
      }
      assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await assertPlayback(context);
    } finally { await cleanup(context); }
    for (const retirement of ["source", "account"]) {
      const invalid = await setup(), { page } = invalid;
      try {
        const sheet = await openSettings(page);
        await page.evaluate(async retirement => {
          if (retirement === "source") __fixtureActiveUrl = __fixtureAlternateUrl;
          else { const { setAccountOwner } = await import("/js/account-owner.js"); setAccountOwner(location.origin, "account:writeB"); }
        }, retirement);
        if (retirement === "source") await settingsClose(sheet).click(); else await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached" }); await frames(page);
        assert.equal(await page.locator(".music-mobile-full-player").count(), 1);
        assert.equal(await settingsTrigger(page).evaluate(node => document.activeElement === node), false, "an invalid owner may dismiss its visible sheet without scheduling stale focus");
        await assertPlayback(invalid);
      } finally { await cleanup(invalid); }
    }
  });
  await run("playback settings: controls retain Audio and an open sheet rebinds after natural next track", async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      const sheet = await openSettings(page), speed = sheet.locator(".music-mobile-speed select"), volume = sheet.locator('input[type="range"]');
      await speed.selectOption("1.25");
      const beforeVolume = Number(await volume.inputValue()); await volume.focus(); await page.keyboard.press("ArrowLeft");
      const nextVolume = Number(await volume.inputValue()); assert.equal(nextVolume, beforeVolume - 1);
      await sheet.locator(".music-mobile-playback-shuffle").click();
      assert.deepEqual(await page.evaluate(() => { const f = __musicListFixture; return {
        rate: f.audio().playbackRate, stateRate: f.state.playbackSpeed, savedRate: Number(localStorage.getItem("fanhao.android.music.playbackSpeed")),
        volume: f.audio().volume, stateVolume: f.state.volume, savedVolume: Number(localStorage.getItem("fanhao.android.music.volume")),
        shuffle: f.state.shuffle, savedShuffle: localStorage.getItem("fanhao.android.music.shuffle") }; }),
      { rate: 1.25, stateRate: 1.25, savedRate: 1.25, volume: nextVolume / 100, stateVolume: nextVolume / 100, savedVolume: nextVolume / 100, shuffle: true, savedShuffle: "1" });
      await assertPlayback(context);
      await page.evaluate(() => { __musicListFixture.audio().currentTime = 180; __musicListFixture.audio().dispatchEvent(new Event("ended")); });
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.state.loading && !__musicListFixture.audio().paused);
      assert.equal(await sheet.count(), 1, "natural track advancement retains the settings surface");
      assert.equal(await sheet.getByText(fixture.get(base, owner, "T2").title, { exact: true }).count(), 1);
      await page.evaluate(() => { const f = __musicListFixture; f.audio().currentTime = 37.5; Object.assign(__writePlayback, { id: f.state.current.id, title: f.state.current.title, positionMs: f.state.current.positionMs }); });
      const plan = fixture.plan("rating"); await rating(page, 2); await bounded(plan.accepted);
      assert.equal(plan.record.id, "T2"); await finish(page, plan);
      assert.equal(fixture.get(base, owner).rating, 0); assert.equal(fixture.get(base, owner, "T2").rating, 2);
      assert.equal(await sheet.locator(".music-mobile-rating").getAttribute("aria-label"), "评分：2");
      await assertPlayback(context, { extraReads: 1 });
    } finally { await cleanup(context); }
  });
  await run("playback settings: real A playback while browsing B exposes retryable score errors and writes only A", async () => {
    const context = await setup(), { page, fixture } = context;
    try {
      await page.setViewportSize({ width: 320, height: 568 }); await browse(page, alternateBase);
      const sheet = await openSettings(page), failed = fixture.plan("rating", { error: "settings score unavailable" });
      await sheet.getByRole("button", { name: "设为 4 星", exact: true }).click(); await bounded(failed.accepted);
      assert.equal(failed.record.source, base); assert.equal(failed.record.owner, owner); await finish(page, failed);
      const alert = page.getByRole("alert"); assert.match(await alert.textContent(), /settings score unavailable/);
      assert.equal(await centerHit(alert, { touch: false }), true, "a rating error must be readable above the full player instead of hidden beneath it");
      const success = fixture.plan("rating"); await rating(page, 4); await bounded(success.accepted);
      assert.equal(success.record.source, base); assert.deepEqual(success.record.body, { rating: 4 }); await finish(page, success);
      await assertFields(page, { rating: 4, listRating: 0 });
      const clear = fixture.plan("rating"); await sheet.getByRole("button", { name: "清除评分", exact: true }).click(); await bounded(clear.accepted);
      assert.equal(clear.record.source, base); assert.deepEqual(clear.record.body, { rating: 0 }); await finish(page, clear);
      await assertFields(page); assert.equal(fixture.get(alternateBase, owner).rating, 0); await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  await run("playback settings: deliberate Tab after close cancels pending return focus", async () => {
    const context = await setup(), { page } = context;
    try {
      const sheet = await openSettings(page);
      await settingsClose(sheet).hover(); await page.mouse.down();
      await page.evaluate(() => {
        window.__settingsSavedRaf = window.requestAnimationFrame.bind(window); window.__settingsRafs = [];
        window.requestAnimationFrame = callback => { __settingsRafs.push(callback); return 1000000 + __settingsRafs.length; };
      });
      await page.mouse.up(); await page.keyboard.press("Tab");
      await page.evaluate(() => { window.__settingsUserTarget = document.activeElement; });
      await page.evaluate(() => {
        window.requestAnimationFrame = __settingsSavedRaf;
        for (const callback of __settingsRafs.splice(0)) callback(performance.now());
      });
      await frames(page);
      assert.equal(await page.evaluate(() => document.activeElement === __settingsUserTarget), true, "the one-shot close focus must not override a newer Tab intent");
      await assertPlayback(context);
    } finally { await page.evaluate(() => { if (window.__settingsSavedRaf) window.requestAnimationFrame = __settingsSavedRaf; }); await cleanup(context); }
  });
  const mini = page => page.locator(".music-mobile-mini-player");
  const miniOpen = page => page.locator(".music-mobile-mini-open");
  const fullDismiss = page => page.locator(".music-mobile-full-dismiss");
  const activateMini = async (page, control, method) => {
    if (method === "click") await control.click();
    else {
      await control.focus(); assert.equal(await control.evaluate(node => document.activeElement === node), true, "the real mini control must be keyboard focusable");
      await page.keyboard.down(method); await page.keyboard.up(method);
    }
  };
  const resetPlaybackSnapshot = async page => page.evaluate(() => {
    const f = __musicListFixture; f.audio().currentTime = 37.5;
    Object.assign(__writePlayback, { id: f.state.current.id, title: f.state.current.title, positionMs: f.state.current.positionMs });
  });
  const deepAnchor = async page => {
    await page.evaluate(() => { const row = document.querySelector('[data-track-id="T150"]'); scrollTo(0, row.getBoundingClientRect().top + scrollY - 140); });
    await frames(page);
    return page.evaluate(() => ({ y: scrollY, top: document.querySelector('[data-track-id="T150"]').getBoundingClientRect().top }));
  };
  const assertAnchor = async (page, saved) => {
    const actual = await page.evaluate(() => ({ y: scrollY, top: document.querySelector('[data-track-id="T150"]').getBoundingClientRect().top }));
    assert(Math.abs(actual.y - saved.y) <= 1 && Math.abs(actual.top - saved.top) <= 1, `mini/full roundtrip preserves the actual list anchor: ${JSON.stringify({ saved, actual })}`);
  };
  await run("mini player: long titles and native entry plus shortcuts fit 320 and 390", async () => {
    const title = "合成长歌名用于检查手机迷你播放器".repeat(3) + "ContinuousLatinTitleWithoutSpaces".repeat(3), artist = "合成长歌手名称".repeat(5);
    const context = await setup({ metadata: { title, artist } }), { page } = context;
    try {
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 }); await frames(page);
        assert.equal(await miniOpen(page).getAttribute("aria-label"), `打开播放器：${title}，${artist}`);
        assert.equal(await miniOpen(page).evaluate(node => node.tagName), "BUTTON");
        const result = await mini(page).evaluate(node => {
          const rect = node.getBoundingClientRect(), open = node.querySelector(".music-mobile-mini-open"), title = open.querySelector("strong"), titleBox = title.getBoundingClientRect();
          const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT), text = walker.nextNode(), range = document.createRange();
          range.setStart(text, 0); range.setEnd(text, Math.min(2, text.textContent.length)); const prefix = range.getBoundingClientRect();
          const controls = [...node.querySelectorAll(":scope > button")].map(control => control.getBoundingClientRect());
          const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
          const hint = [...open.querySelectorAll("small,span")].find(child => child.textContent.trim() === "打开播放器"), hintBox = hint?.getBoundingClientRect();
          return { controls: controls.length, touch: controls.every(box => box.width >= 44 && box.height >= 44),
            inside: controls.every(box => box.left >= rect.left - 1 && box.right <= rect.right + 1 && box.top >= rect.top - 1 && box.bottom <= rect.bottom + 1),
            overlap: controls.some((box, index) => controls.slice(index + 1).some(other => overlap(box, other))),
            prefix: prefix.width > 0 && prefix.height > 0 && prefix.left >= titleBox.left - 1 && prefix.right <= titleBox.right + 1,
            twoLines: Math.abs(titleBox.height - parseFloat(getComputedStyle(title).lineHeight) * 2) <= 1,
            hint: Boolean(hintBox && hintBox.width > 0 && hintBox.height > 0 && getComputedStyle(hint).display !== "none" && !overlap(titleBox, hintBox)),
            overflow: document.documentElement.scrollWidth > innerWidth };
        });
        assert.deepEqual(result, { controls: 4, touch: true, inside: true, overlap: false, prefix: true, twoLines: true, hint: true, overflow: false });
        for (const button of await mini(page).locator(":scope > button").all()) assert.equal(await centerHit(button), true);
        await assertPlayback(context);
      }
    } finally { await cleanup(context); }
  });
  await run("mini player: native mouse Enter and Space roundtrips retain deep scroll and focus", async () => {
    for (const width of [320, 390]) {
      const context = await setup({ tracks: 300, width }), { page } = context;
      try {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
        const anchor = await deepAnchor(page); assert(anchor.y > 10000);
        await page.evaluate(() => { window.__miniQueue = __musicListFixture.state.queue; });
        for (const method of legacyMiniKeyboard ? ["Enter"] : ["click", "Enter", "Space"]) {
          await activateMini(page, miniOpen(page), method); await frames(page);
          assert.equal(await page.locator(".music-mobile-full-player").count(), 1);
          assert.equal(await fullDismiss(page).evaluate(node => document.activeElement === node), true, "opening the player focuses its connected dismiss button");
          await assertAnchor(page, anchor);
          if (method === "click") await fullDismiss(page).click();
          else if (method === "Enter") await page.keyboard.press("Enter");
          else assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true);
          await page.locator(".music-mobile-full-player").waitFor({ state: "detached" }); await frames(page);
          assert.equal(await miniOpen(page).evaluate(node => document.activeElement === node), true);
          await assertAnchor(page, anchor); assert.equal(await page.evaluate(() => __musicListFixture.state.queue === __miniQueue), true);
          await assertPlayback(context);
        }
      } finally { await cleanup(context); }
    }
  });
  await run("mini player: play next and queue keep separate native click and keyboard actions", async () => {
    for (const method of ["click", "Enter", "Space"]) {
      const context = await setup(), { page } = context;
      try {
        await activateMini(page, mini(page).getByRole("button", { name: "暂停", exact: true }), method); await frames(page);
        assert.equal(await page.locator(".music-mobile-full-player").count(), 0); assert.equal(await page.evaluate(() => __musicListFixture.audio().paused), true);
        await activateMini(page, mini(page).getByRole("button", { name: "播放", exact: true }), method); await frames(page);
        assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await assertPlayback(context);
        await activateMini(page, mini(page).getByRole("button", { name: "下一首", exact: true }), method);
        await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.state.loading && !__musicListFixture.audio().paused);
        assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await resetPlaybackSnapshot(page);
        assert.equal(await miniOpen(page).getAttribute("aria-label"), await page.evaluate(() => `打开播放器：${__musicListFixture.state.current.title}，${__musicListFixture.state.current.artist}`));
        await activateMini(page, mini(page).getByRole("button", { name: "播放队列", exact: true }), method); await frames(page);
        assert.equal(await page.getByRole("dialog", { name: "播放队列", exact: true }).count(), 1);
        assert.equal(await page.getByRole("button", { name: "关闭队列", exact: true }).evaluate(node => document.activeElement === node), true);
        assert.equal(await page.getByRole("dialog", { name: "播放设置", exact: true }).count(), 0);
        assert.equal(await page.locator(".music-mobile-track-actions-sheet").count(), 0);
        assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true); await frames(page);
        assert.equal(await page.getByRole("dialog", { name: "播放队列", exact: true }).count(), 0);
        assert.equal(await page.locator(".music-mobile-full-player").count(), 1);
        assert.equal(await page.locator(".music-mobile-full-queue").evaluate(node => document.activeElement === node), true);
        assert.equal(await page.evaluate(() => __fixtureView.handleBack()), true); await frames(page);
        assert.equal(await mini(page).getByRole("button", { name: "播放队列", exact: true }).evaluate(node => document.activeElement === node), true, "queue returns to its actual mini origin");
        await assertPlayback(context, { extraReads: 1 });
      } finally { await cleanup(context); }
    }
  });
  await run("mini player: trusted touch swipes retain entry and shortcut gesture boundaries", async () => {
    const context = await setup({ touch: true, tracks: 3, width: 390 }), { page } = context;
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (locator, dx, dy) => {
      const box = await locator.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx / 2, y: y + dy / 2 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y: y + dy }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    try {
      await swipe(miniOpen(page), -70, 0);
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.state.loading);
      await page.waitForTimeout(300); assert.equal(await page.locator(".music-mobile-full-player").count(), 0);
      await swipe(miniOpen(page), 70, 0);
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1" && !__musicListFixture.state.loading);
      await page.waitForTimeout(300); assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await resetPlaybackSnapshot(page);
      await swipe(mini(page).getByRole("button", { name: "暂停", exact: true }), 0, -70); await frames(page);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await assertPlayback(context, { extraReads: 2 });
      const point = await miniOpen(page).evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2 }; });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }); await frames(page);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 0);
      await activateMini(page, miniOpen(page), "Enter"); await frames(page);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 1, "a cancelled touch cannot suppress the next native keyboard click");
      await fullDismiss(page).click(); await frames(page);
      await swipe(miniOpen(page), 0, -70); await frames(page);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 1);
      assert.equal(await fullDismiss(page).evaluate(node => document.activeElement === node), true);
      await fullDismiss(page).click(); await frames(page);
      assert.equal(await miniOpen(page).evaluate(node => document.activeElement === node), true); await assertPlayback(context, { extraReads: 2 });
    } finally { await cdp.detach(); await cleanup(context); }
  });
  await run("mini player: retired mini and fullscreen nodes cannot change the new surface", async () => {
    const context = await setup({ touch: true }), { page } = context;
    try {
      await mini(page).evaluate(node => {
        window.__retiredMini = node; window.__retiredMiniButtons = [...node.querySelectorAll(":scope > button")];
        const box = __retiredMiniButtons[0].getBoundingClientRect();
        window.__retiredMiniStart = { identifier: 1, clientX: box.left + box.width * .75, clientY: box.top + box.height / 2 };
        const start = new Event("touchstart", { bubbles: true }); Object.defineProperty(start, "touches", { value: [__retiredMiniStart] });
        __retiredMiniButtons[0].dispatchEvent(start);
      });
      await browse(page, base, { sort: "title" });
      await page.evaluate(() => {
        for (const node of __retiredMiniButtons) node.click();
        const end = new Event("touchend", { bubbles: true }); Object.defineProperty(end, "touches", { value: [] });
        Object.defineProperty(end, "changedTouches", { value: [{ ...__retiredMiniStart, clientX: __retiredMiniStart.clientX - 70 }] });
        __retiredMiniButtons[0].dispatchEvent(end);
      });
      await frames(page); assert.equal(await page.locator(".music-mobile-full-player").count(), 0); await assertPlayback(context);
      await miniOpen(page).click(); await frames(page);
      await fullDismiss(page).evaluate(node => { window.__retiredFullDismiss = node; });
      await fullDismiss(page).click(); await frames(page); await miniOpen(page).click(); await frames(page);
      await page.evaluate(() => __retiredFullDismiss.click()); await frames(page);
      assert.equal(await page.locator(".music-mobile-full-player").count(), 1);
      assert.equal(await fullDismiss(page).evaluate(node => document.activeElement === node), true);
      await fullDismiss(page).click(); await frames(page); await assertPlayback(context);
    } finally { await cleanup(context); }
  });
  await run("mini player: deliberate Tab retires pending fullscreen return focus", async () => {
    const context = await setup(), { page } = context;
    try {
      await miniOpen(page).click(); await frames(page); await fullDismiss(page).hover(); await page.mouse.down();
      await page.evaluate(() => {
        window.__miniSavedRaf = window.requestAnimationFrame.bind(window); window.__miniRafs = [];
        window.requestAnimationFrame = callback => { __miniRafs.push(callback); return 2000000 + __miniRafs.length; };
      });
      await page.mouse.up(); await page.keyboard.press("Tab");
      await page.evaluate(() => { window.__miniUserTarget = document.activeElement; window.requestAnimationFrame = __miniSavedRaf; for (const callback of __miniRafs.splice(0)) callback(performance.now()); });
      await frames(page); assert.equal(await page.evaluate(() => document.activeElement === __miniUserTarget), true);
      await assertPlayback(context);
    } finally { await page.evaluate(() => { if (window.__miniSavedRaf) window.requestAnimationFrame = __miniSavedRaf; }); await cleanup(context); }
  });
}

async function verifyMusicTrackRows() {
  const chinese = "合成长歌名用来检查窄屏歌曲列表是否仍然可读".repeat(5);
  const latin = "ContinuousLatinTrackTitleWithoutSpaces".repeat(7);
  const flat = data(4, 0, { total: 4, hasMore: false, tracks: [chinese, latin, chinese, latin].map((title, index) => track(index + 1, {
    title: title + index, artist: "合成歌手", album: "合成专辑", coverUrl: index < 2 ? `/synthetic/cover/${index + 1}.svg` : ""
  })) });
  const search = data(3, 0, { total: 3, hasMore: false, tracks: [
    track(2, { title: chinese, artist: "合成歌手", coverUrl: "" }),
    track(3, { title: `${chinese} (Live)`, artist: "合成歌手", coverUrl: "" }),
    track(4, { title: latin, artist: "合成歌手", coverUrl: "/synthetic/cover/4.svg" })
  ] });
  const prepare = async (page, body, searching = false) => {
    await page.evaluate(({ body, searching }) => {
      const f = __musicListFixture;
      f.seed(body, { mode: "library", dashboard: false, query: searching ? "合成" : "", searchOpen: searching, searchScope: "songs",
        artistId: "", albumId: "", smartId: "", playlistId: "", trackActionId: "", fullscreen: false,
        searchCollapsedGroups: new Set(), searchExpandedVersionGroups: new Set(),
        current: searching ? { id: "T1", title: "合成背景歌曲", durationMs: 180000 } : body.tracks[0], playing: true, loading: false, loadingMore: false });
      f.audio().paused = false; f.audio().currentTime = 37.5;
      window.__rowAudio = f.audio();
    }, { body, searching });
    await frames(page);
  };
  const assertRows = async (page, searching = false) => {
    for (const row of await page.locator(".music-mobile-track").all()) {
      await row.scrollIntoViewIfNeeded(); await frames(page);
      const result = await row.evaluate(row => {
        const bounds = row.getBoundingClientRect(), title = row.querySelector(".music-mobile-track-title-line > strong"), titleBox = title.getBoundingClientRect();
        const text = row.querySelector(".music-mobile-track-text").getBoundingClientRect(), side = row.querySelector(".music-mobile-track-side").getBoundingClientRect();
        const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > .5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > .5;
        const inside = box => box.left >= bounds.left - 1 && box.right <= bounds.right + 1 && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
        const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT), range = document.createRange();
        let node, remaining = 2, first = null;
        while ((node = walker.nextNode())) {
          if (!node.textContent.length) continue;
          if (!first) { first = node; range.setStart(node, 0); }
          const take = Math.min(remaining, node.textContent.length); range.setEnd(node, take); remaining -= take;
          if (!remaining) break;
        }
        const prefix = first && remaining === 0 && [...range.getClientRects()].some(rect => rect.width > 0 && rect.height > 0
          && rect.left >= titleBox.left - 2 && rect.right <= titleBox.right + 2 && rect.top >= titleBox.top - 2 && rect.bottom <= titleBox.bottom + 2);
        const cover = row.querySelector(".music-mobile-cover"), coverVisible = getComputedStyle(cover).display !== "none";
        const visibleParts = [...row.children].filter(node => getComputedStyle(node).display !== "none").map(node => node.getBoundingClientRect());
        const actions = [...row.querySelectorAll(".track-favorite,.track-more,.music-mobile-search-version-toggle")], boxes = actions.map(node => node.getBoundingClientRect());
        const match = row.querySelector(".music-mobile-track-match"), matchBox = match?.getBoundingClientRect();
        return { height: bounds.height, title: title.textContent, prefix: Boolean(prefix),
          inside: visibleParts.every(inside) && boxes.every(inside), overlap: overlap(text, side) || boxes.some((box, index) => boxes.slice(index + 1).some(other => overlap(box, other)))
            || Boolean(matchBox && overlap(titleBox, matchBox)),
          touch: boxes.every(box => box.width >= 44 && box.height >= 44), viewport: bounds.left >= 0 && bounds.right <= innerWidth,
          cover: coverVisible, coverLazy: cover.querySelector("img").loading === "lazy", match: match?.textContent || "",
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(result.prefix, true, "the real first two title characters must have nonzero unclipped Range geometry");
      assert.equal(result.inside, true); assert.equal(result.overlap, false); assert.equal(result.touch, true, "row actions retain 44px touch boxes");
      assert.equal(result.viewport, true); assert.equal(result.overflow, false); assert.equal(result.coverLazy, true);
      assert.equal(result.cover, !(await row.getAttribute("class")).split(/\s+/).includes("no-cover"));
      if (searching) assert(result.match.length > 0); else assert.equal(result.height, 80);
      for (const action of await row.locator(".track-favorite,.track-more,.music-mobile-search-version-toggle").all()) {
        await action.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" })); await frames(page);
        const target = await action.evaluate(node => { const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return { reachable: box.top >= 0 && box.bottom <= innerHeight && (hit === node || node.contains(hit)),
            label: node.getAttribute("aria-label") || node.textContent, top: box.top, bottom: box.bottom, hit: hit?.className || hit?.tagName || "none" }; });
        assert.equal(target.reachable, true, `visible action centers must hit their own control: ${JSON.stringify(target)}`);
      }
    }
  };
  await run("row layout: flat titles and touch actions fit narrow viewports", async () => {
    const page = await newPage();
    try {
      await prepare(page, flat);
      for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await assertRows(page);
        assert.deepEqual(await page.locator(".music-mobile-track-title-line > strong").allTextContents(), flat.tracks.map(track => track.title));
        assert.equal(await page.evaluate(() => __musicListFixture.audio() === __rowAudio && __musicListFixture.audio().currentTime === 37.5), true);
      }
    } finally { await page.close(); }
  });
  await run("row layout: real search matches and version markers keep readable title space", async () => {
    const page = await newPage();
    try {
      await prepare(page, search, true);
      assert.equal(await page.locator(".music-mobile-search-track-version-group").count(), 1);
      assert.equal(await page.locator(".music-mobile-search-version-toggle").textContent(), "2 个版本");
      assert(await page.locator(".music-mobile-track-text mark").count() > 0);
      for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
        await page.setViewportSize(viewport); await assertRows(page, true);
      }
      await page.locator(".music-mobile-search-version-toggle").click();
      assert.equal(await page.locator(".music-mobile-search-version-list").count(), 1); await assertRows(page, true);
      await page.locator(".music-mobile-search-version-toggle").click();
      assert.equal(await page.locator(".music-mobile-search-version-list").count(), 0);
      assert.equal(await page.evaluate(() => __musicListFixture.state.current.id), "T1");
      assert.equal(await page.evaluate(() => __musicListFixture.audio() === __rowAudio && __musicListFixture.audio().currentTime === 37.5), true);
    } finally { await page.close(); }
  });
  await run("row layout: real row and child keyboard/mouse activation stay distinct", async () => {
    const page = await newPage({ width: 320 }), playReads = [];
    const moreBody = { ...flat, tracks: flat.tracks.map(item => ({ ...item,
      artist: "合成长歌手名称".repeat(5) + "ContinuousArtistName".repeat(3), album: "合成长专辑名称".repeat(5) + "ContinuousAlbumName".repeat(3) })) };
    page.on("request", request => { const url = new URL(request.url()); if (request.method() === "GET" && /^\/api\/music\/tracks\/T\d+$/.test(url.pathname)) playReads.push(url.pathname); });
    const activate = async (locator, method) => {
      await locator.hover();
      if (method === "click") await locator.click();
      else { await locator.focus(); await page.keyboard.down(method); await page.keyboard.up(method); }
    };
    try {
      for (const kind of ["favorite", "more", "versions"]) for (const method of ["click", "Enter", "Space"]) {
        await page.setViewportSize({ width: 320, height: 568 });
        await prepare(page, kind === "versions" ? search : kind === "more" ? moreBody : flat, kind === "versions");
        const row = page.locator('.music-mobile-track[data-track-id="T2"]');
        const control = row.locator(kind === "favorite" ? ".track-favorite" : kind === "more" ? ".track-more" : ".music-mobile-search-version-toggle");
        const before = playReads.length;
        await control.hover(); await frames(page);
        assert.equal(playReads.length, before); assert.equal(await page.evaluate(() => __musicListFixture.state.current.id), "T1");
        if (kind === "favorite") {
          const candidate = flat.tracks[1], gate = hold(url => url.pathname === "/api/music/tracks/T2/favorite", { track: { ...candidate, favorite: true } });
          const action = page.waitForRequest(request => /\/api\/music\/tracks\/T2(?:\/favorite)?$/.test(new URL(request.url()).pathname));
          try {
            await activate(control, method); const request = await action;
            assert.equal(request.method(), "POST", "a descendant key must activate favorite instead of issuing a playback GET");
            assert.equal(new URL(request.url()).pathname, "/api/music/tracks/T2/favorite");
            assert.deepEqual(request.postDataJSON(), { favorite: true });
            await requested(gate); gate.release(); await page.waitForFunction(() => __musicListFixture.state.data.tracks.find(track => track.id === "T2").favorite);
          } finally { gate.release(); }
        } else {
          await activate(control, method); await frames(page);
          assert.equal(playReads.length, before, "child actions must not bubble into row playback");
          if (kind === "more") {
            const sheet = page.locator(".music-mobile-track-actions-sheet"); await sheet.waitFor({ state: "visible" });
            assert.equal(await page.evaluate(() => __musicListFixture.state.trackActionId), "T2");
            assert.deepEqual(await sheet.locator(".music-mobile-track-action-choice > strong").allTextContents(),
              ["立即播放", "下一首播放", "加入队列", "加入歌单", "收藏歌曲", "查看歌手", "查看专辑"]);
            assert.equal(await sheet.locator(".music-mobile-track-actions-head strong").textContent(), moreBody.tracks[1].title);
            assert.equal(await sheet.getByRole("button", { name: "查看歌手", exact: true }).locator("small").textContent(), moreBody.tracks[1].artist);
            assert.equal(await sheet.getByRole("button", { name: "查看专辑", exact: true }).locator("small").textContent(), moreBody.tracks[1].album);
            for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 568, height: 320 }]) {
              await page.setViewportSize(viewport); await frames(page);
              assert.deepEqual(await sheet.evaluate(sheet => {
                const bounds = sheet.getBoundingClientRect(), failures = [];
                const textFits = node => {
                  const range = document.createRange(), box = node.getBoundingClientRect(); range.selectNodeContents(node);
                  const rects = [...range.getClientRects()];
                  const fits = rects.length > 0 && rects.every(rect => rect.width > 0 && rect.height > 0 && rect.left >= box.left - 2
                    && rect.right <= box.right + 2 && rect.top >= box.top - 2 && rect.bottom <= box.bottom + 2);
                  if (!fits) failures.push({ text: node.textContent.slice(0, 30), width: box.width, height: box.height,
                    rects: rects.filter(rect => !rect.width || !rect.height || rect.left < box.left - 2 || rect.right > box.right + 2 || rect.top < box.top - 2 || rect.bottom > box.bottom + 2)
                      .slice(0, 2).map(rect => ({ width: rect.width, height: rect.height, left: rect.left - box.left, top: rect.top - box.top })) });
                  return fits;
                };
                return { panel: bounds.left >= 0 && bounds.right <= innerWidth && sheet.scrollWidth <= sheet.clientWidth + 1,
                  document: document.documentElement.scrollWidth <= innerWidth,
                  // The four primary descriptions are intentionally hidden; their
                  // labels and every displayed metadata field still need full text.
                  text: [...sheet.querySelectorAll(".music-mobile-track-actions-head strong,.music-mobile-track-actions-head small,.music-mobile-track-action-choice > strong,.music-mobile-track-action-choice:not(.primary) > small")].map(textFits).every(Boolean), failures };
              }), { panel: true, document: true, text: true, failures: [] }, `${viewport.width}px long track action text must remain inside its own boxes`);
              for (const choice of await sheet.locator(".music-mobile-track-action-choice").all()) {
                await choice.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" })); await frames(page);
                assert.equal(await choice.evaluate(node => { const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                  return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth
                    && box.top >= 0 && box.bottom <= innerHeight && (hit === node || node.contains(hit)); }), true, "all seven real actions remain scrollable touch targets");
              }
              await sheet.evaluate(node => { node.scrollTop = node.scrollHeight; });
              const done = sheet.locator(".music-mobile-track-actions-head button");
              await done.evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" })); await frames(page);
              assert.equal(await done.evaluate(node => { const box = node.getBoundingClientRect(), hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
                return box.width >= 44 && box.height >= 44 && box.top >= 0 && box.bottom <= innerHeight && (hit === node || node.contains(hit)); }), true);
            }
            await sheet.locator(".music-mobile-track-actions-head button").click();
            await sheet.waitFor({ state: "detached" });
            assert.equal(await page.evaluate(() => __musicListFixture.state.trackActionId), "");
          } else assert.equal(await page.locator(".music-mobile-search-version-list").count(), 1);
        }
        assert.equal(playReads.length, before); assert.equal(await page.evaluate(() => __musicListFixture.state.current.id), "T1");
        assert.equal(await page.evaluate(() => __musicListFixture.audio() === __rowAudio && __musicListFixture.audio().currentTime === 37.5), true);
      }
      for (const method of ["click", "Enter", "Space"]) {
        await prepare(page, flat); const before = playReads.length, row = page.locator('.music-mobile-track[data-track-id="T2"]');
        await activate(method === "click" ? row.locator(".music-mobile-track-text") : row, method);
        await page.waitForFunction(() => __musicListFixture.state.current.id === "T2" && !__musicListFixture.audio().paused);
        assert.equal(playReads.length - before, 1); assert.equal(await page.evaluate(() => __musicListFixture.audio() === __rowAudio), true);
      }
    } finally { await page.close(); }
  });
}

async function verifyContainedRows() {
  for (const count of [80, 1000]) await run(`full CSS flat ${count}: calibrated scroll extent and cold layout`, async () => {
    const current = await newPage(), baseline = await newPage({ containment: false });
    try {
      assert.equal(await current.evaluate(() => CSS.supports("content-visibility", "auto") && CSS.supports("contain-intrinsic-block-size", "auto 65px")), true);
      const body = data(count), before = await layoutSamples(baseline, body), after = await layoutSamples(current, body);
      const oldGeometry = await geometry(baseline), newGeometry = await geometry(current);
      assert.equal(newGeometry.contentVisibility, "auto", "actual full CSS must skip offscreen flat rows");
      assert.equal(newGeometry.intrinsic, "auto 65px"); assert.equal(oldGeometry.contentVisibility, "visible");
      assert.equal(newGeometry.count, count); assert.equal(newGeometry.first, 80); assert.equal(newGeometry.last, 80);
      assert.equal(newGeometry.bodyHeight, oldGeometry.bodyHeight, "intrinsic content size must include the existing padding/border exactly");
      assert.equal(newGeometry.gap, oldGeometry.gap); assert.equal(oldGeometry.skippedTail, false);
      if (count === 1000) {
        assert.equal(newGeometry.skippedTail, true);
      }
      // CPU timing is diagnostic, not a load-sensitive CI threshold. Skipped
      // descendants, unchanged geometry and interaction are the fixed gates.
      console.log(JSON.stringify({ mode: "full-css-containment", count, baseline: before, current: after, geometry: newGeometry }));
    } finally { await current.close(); await baseline.close(); }
  });
  await run("full CSS resize/long labels retain row geometry and visible content", async () => {
    const page = await newPage(), baseline = await newPage({ containment: false });
    const body = data(1000); body.tracks = body.tracks.map((item, index) => ({ ...item, title: "很长的歌曲标题 Synthetic " .repeat(12) + index, artist: "很长歌手 Artist ".repeat(12), album: "很长专辑 Album ".repeat(12), coverUrl: index % 2 ? item.coverUrl : "", favorite: index % 3 === 0, rating: 5 }));
    try {
      await page.evaluate(body => __musicListFixture.seed(body), body); await baseline.evaluate(body => __musicListFixture.seed(body), body);
      for (const width of [320, 380, 430, 720, 430]) {
        await page.setViewportSize({ width, height: 900 }); await baseline.setViewportSize({ width, height: 900 }); await frames(page); await frames(baseline);
        const actual = await geometry(page), expected = await geometry(baseline);
        assert.equal(actual.first, expected.first); assert.equal(actual.last, expected.last); assert.equal(actual.bodyHeight, expected.bodyHeight);
        await page.evaluate(selector => document.querySelectorAll(selector)[499].scrollIntoView({ block: "center", behavior: "instant" }), flatRows); await frames(page);
        const visible = await page.evaluate(selector => {
          const row = document.querySelectorAll(selector)[499], bounds = row.getBoundingClientRect();
          const children = [...row.children].filter(child => getComputedStyle(child).display !== "none");
          const title = row.querySelector("strong");
          return { rendered: row.checkVisibility({ contentVisibilityAuto: true }), height: bounds.height, visible: bounds.top >= 0 && bounds.bottom <= innerHeight, inside: children.every(child => { const box = child.getBoundingClientRect(); return box.top >= bounds.top && box.bottom <= bounds.bottom; }), titleTruncated: title.scrollWidth > title.clientWidth || title.scrollHeight > title.clientHeight };
        }, flatRows);
        assert.deepEqual(visible, { rendered: true, height: 80, visible: true, inside: true, titleTruncated: true });
        await page.evaluate(() => window.scrollTo(0, 0));
      }
    } finally { await page.close(); await baseline.close(); }
  });
  await run("missing cover/short metadata keep the same placeholder and scroll target", async () => {
    const page = await newPage(), baseline = await newPage({ containment: false });
    const body = data(1000); body.tracks = body.tracks.map(item => ({ id: item.id, title: "短", streamUrl: item.streamUrl }));
    try {
      await page.evaluate(body => __musicListFixture.seed(body), body); await baseline.evaluate(body => __musicListFixture.seed(body), body); await frames(page); await frames(baseline);
      const actual = await geometry(page), expected = await geometry(baseline);
      assert.equal(actual.first, expected.first); assert.equal(actual.last, expected.last); assert.equal(actual.bodyHeight, expected.bodyHeight);
      await page.evaluate(selector => document.querySelectorAll(selector)[999].scrollIntoView({ block: "center", behavior: "instant" }), flatRows); await frames(page);
      assert.deepEqual(await page.evaluate(selector => { const row = document.querySelectorAll(selector)[999], box = row.getBoundingClientRect(); return { rendered: row.checkVisibility({ contentVisibilityAuto: true }), height: box.height, visible: box.top >= 0 && box.bottom <= innerHeight }; }, flatRows), { rendered: true, height: expected.last, visible: true });
    } finally { await page.close(); await baseline.close(); }
  });
  await run("1000-row tail scroll preserves observer/player and lazy covers", async () => {
    const requestStart = requests.length, page = await newPage(); try {
      await seed(page, 1000); await frames(page);
      await page.evaluate(selector => {
        const f = __musicListFixture; f.state.current = f.state.data.tracks[0]; f.audio().paused = false; f.audio().currentTime = 57; f.render();
        snapshot(); window.__tail = document.querySelectorAll(selector)[999]; window.__tailIntersections = [];
        window.__tailObserver = new IntersectionObserver(entries => __tailIntersections.push(...entries.map(entry => entry.isIntersecting))); __tailObserver.observe(__tail);
      }, flatRows);
      await page.waitForFunction(() => __tailIntersections.includes(false));
      await frames(page); await page.waitForTimeout(650);
      assert.equal(await page.evaluate(() => __tail.firstElementChild.checkVisibility({ contentVisibilityAuto: true })), false);
      const covers = requests.slice(requestStart).filter(key => /^\/synthetic\/cover\/\d+\.svg$/.test(new URL(key, base).pathname));
      assert(new Set(covers).size < 1000, "native lazy covers must not eagerly request all rows");
      assert(!covers.includes("/synthetic/cover/1000.svg"), "an offscreen tail cover must wait until scrolling");
      const baselineStart = requests.length, baseline = await newPage({ containment: false });
      try {
        await seed(baseline, 1000); await frames(baseline); await baseline.evaluate(() => {
          const f = __musicListFixture; f.state.current = f.state.data.tracks[0]; f.audio().paused = false; f.audio().currentTime = 57; f.render(); snapshot();
        });
        await frames(baseline); await baseline.waitForTimeout(650);
        const oldCovers = new Set(requests.slice(baselineStart).filter(key => /^\/synthetic\/cover\/\d+\.svg$/.test(new URL(key, base).pathname)));
        assert.equal(new Set(covers).size, oldCovers.size, "containment must preserve the same native lazy window at the same row positions");
        console.log(JSON.stringify({ mode: "lazy-cover-window", current: new Set(covers).size, baseline: oldCovers.size, total: 1000 }));
      } finally { await baseline.close(); }
      await page.evaluate(() => __tail.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.waitForFunction(() => __tailIntersections.includes(true)); await frames(page);
      assert.equal(await page.evaluate(() => __tail.firstElementChild.checkVisibility({ contentVisibilityAuto: true })), true);
      await page.waitForFunction(() => __tail.querySelector(".music-mobile-cover img").complete && __tail.querySelector(".music-mobile-cover img").naturalWidth > 0);
      await page.evaluate(() => { __row.dataset.fixtureObserved = "tail-return"; window.scrollTo(0, 0); }); await frames(page);
      assert.deepEqual(await page.evaluate(() => ({ row: __row.isConnected, mini: __mini.isConnected, observer: __observerCount > 0, sameTail: __tail === document.querySelector('[data-track-id="T1000"]'), current: document.querySelector('[data-track-id="T1"]').classList.contains("playing"), time: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused })), { row: true, mini: true, observer: true, sameTail: true, current: true, time: 57, paused: false });
    } finally { await page.close(); }
  });
  await run("current-track locate after full list return renders the skipped row", async () => {
    const page = await newPage(); try {
      await seed(page, 1000); await page.evaluate(() => {
        const f = __musicListFixture; f.state.current = f.state.data.tracks[999]; f.audio().paused = false; f.audio().currentTime = 57; f.render();
        snapshot();
      });
      // The real locate click arrives after renderShell's deferred scroll restore.
      await frames(page); await page.evaluate(() => window.scrollTo(0, 0)); await frames(page);
      await page.evaluate(() => __musicListFixture.locate());
      await page.waitForFunction(() => { const row = document.querySelector('[data-track-id="T1000"]'), box = row.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
      assert.deepEqual(await page.evaluate(() => ({ rendered: document.querySelector('[data-track-id="T1000"]').checkVisibility({ contentVisibilityAuto: true }), active: document.querySelector('[data-track-id="T1000"]').classList.contains("active"), row: __row.isConnected, mini: __mini.isConnected, time: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused })), { rendered: true, active: true, row: true, mini: true, time: 57, paused: false });
      await page.evaluate(() => { window.scrollTo(0, 0); __musicListFixture.render(); }); await frames(page);
      await page.evaluate(() => __musicListFixture.locate());
      await page.waitForFunction(() => { const box = document.querySelector('[data-track-id="T1000"]').getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; });
      assert.equal(await page.locator(`${flatRows}[data-track-id="T1000"]`).count(), 1);
    } finally { await page.close(); }
  });
  await run("skipped rows remain focusable and actual keyboard/click playback works", async () => {
    const page = await newPage(); try {
      await seed(page, 1000); await frames(page);
      await page.evaluate(() => document.querySelector('[data-track-id="T1000"]').focus()); await frames(page);
      assert.deepEqual(await page.evaluate(() => { const row = document.querySelector('[data-track-id="T1000"]'), box = row.getBoundingClientRect(); return { focused: document.activeElement === row, visible: box.top < innerHeight && box.bottom > 0, rendered: row.checkVisibility({ contentVisibilityAuto: true }), outline: getComputedStyle(row).outlineWidth }; }), { focused: true, visible: true, rendered: true, outline: "2px" });
      await page.keyboard.press("Enter"); await page.waitForFunction(() => __musicListFixture.state.current?.id === "T1000" && !__musicListFixture.audio().paused);
      const selected = page.locator(`${flatRows}[data-track-id="T999"]`); await selected.scrollIntoViewIfNeeded(); await selected.click();
      await page.waitForFunction(() => __musicListFixture.state.current?.id === "T999" && !__musicListFixture.audio().paused);
      assert.equal(await page.locator(`${flatRows}[data-track-id="T999"][data-current="true"].playing`).count(), 1);
    } finally { await page.close(); }
  });
  await run("smart flat rows opt in while grouped search and other views retain their CSS", async () => {
    const page = await newPage(); try {
      await page.evaluate(body => __musicListFixture.seed(body, { mode: "smart", smartId: "synthetic", query: "", searchOpen: false }), data(300)); await frames(page);
      assert.equal((await geometry(page)).contentVisibility, "auto");
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".music-mobile-mini-player")).contentVisibility), "visible");
      await page.evaluate(body => __musicListFixture.seed(body, { mode: "library", smartId: "", query: "Synthetic", searchOpen: true, searchScope: "songs", current: body.tracks[0] }), data(80)); await frames(page);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".music-mobile-search-result-group .music-mobile-track")).contentVisibility), "visible");
    } finally { await page.close(); }
  });
}

async function heldStartup({ params = { mode: "library", dashboard: "0" }, body = data(80), smartBody = auxiliarySmart, playlistBody = auxiliaryPlaylists, error = "", ignoreAbort = false } = {}) {
  const primaryPath = params.playlistId ? `/api/music/playlists/${params.playlistId}` : params.mode === "artists" ? "/api/music/artists" : params.mode === "albums" ? "/api/music/albums" : "/api/music/tracks";
  const primary = hold(url => url.pathname === primaryPath && url.origin === base, body);
  const smart = hold(url => url.pathname === "/api/music/smart-playlists" && url.origin === base, smartBody, error);
  const playlists = hold(url => url.pathname === "/api/music/playlists" && url.origin === base, playlistBody, error);
  const detail = params.trackId ? hold(url => url.pathname === `/api/music/tracks/${params.trackId}` && url.origin === base) : null;
  const page = await newPage({ params, waitReady: false, ignoreAbort });
  const group = { page, primary, smart, playlists, detail };
  try {
    await Promise.all([requested(primary), requested(smart), requested(playlists)]);
    primary.release();
    if (detail) await requested(detail);
    else await page.waitForFunction(() => __musicListFixture.state.data && !__musicListFixture.state.loading);
    await frames(page);
    return group;
  } catch (failure) { await closeStartup(group); throw failure; }
}

async function measurePlaybackTicks(page) {
  return page.evaluate(() => {
    const audio = __musicListFixture.audio();
    const host = document.querySelector("#viewContent");
    const shell = host.querySelector(".music-mobile-shell");
    const mini = shell.querySelector(".music-mobile-mini-player");
    const toggle = shell.querySelector("[data-music-playback-toggle]");
    const progress = mini?.querySelector(".music-mobile-progress");
    const observer = new MutationObserver(() => {});
    if (toggle) observer.observe(toggle, { childList: true, characterData: true, subtree: true });
    const original = Element.prototype.querySelector;
    let queries = 0, rootQueries = 0, miniLookups = 0, toggleLookups = 0;
    Element.prototype.querySelector = function (selector) {
      queries++;
      if (this === host || this === shell) rootQueries++;
      if (selector.includes(".music-mobile-mini-player")) miniLookups++;
      if (selector.includes("data-music-playback-toggle")) toggleLookups++;
      return original.call(this, selector);
    };
    const start = performance.now();
    try {
      for (let index = 0; index < 200; index++) {
        audio.currentTime = 20 + index / 10;
        audio.dispatchEvent(new Event("timeupdate"));
      }
    } finally { Element.prototype.querySelector = original; }
    const toggleTextMutations = observer.takeRecords().length;
    observer.disconnect();
    return { queries, rootQueries, miniLookups, toggleLookups, toggleTextMutations, elapsedMs: performance.now() - start,
      progress: progress?.querySelector("input")?.value, currentTime: progress?.firstElementChild?.textContent,
      miniPlaying: mini?.classList.contains("is-playing"), toggle: toggle ? [toggle.textContent, toggle.disabled] : null,
      currentRows: [...shell.querySelectorAll('.music-mobile-track[data-current="true"].playing')].map(row => row.dataset.trackId) };
  });
}

function assertPlaybackTickControls(ticks) {
  assert.equal(ticks.progress, "222", "attached audio updates the visible mini slider");
  assert.equal(ticks.currentTime, "0:39", "attached audio updates the visible mini time");
  assert.equal(ticks.miniPlaying, true);
  assert.equal(ticks.rootQueries, 0, "steady ticks must not search the mounted view or shell for static controls");
  assert.equal(ticks.miniLookups, 0, "steady ticks must reuse the mounted mini player");
  assert.equal(ticks.toggleLookups, 0, "steady ticks must reuse the mounted header playback button, when present");
  assert.equal(ticks.toggleTextMutations, 0, "steady ticks must leave unchanged playback text in place");
}

async function verifyPlaybackTickControls() {
  await run("playback ticks: home header replacement preserves live mini player and updates only the new button", async () => {
    const group = await heldStartup({ params: { mode: "library" } });
    try {
      const { page } = group;
      await page.evaluate(() => __musicListFixture.open("T1"));
      const toggle = page.locator("[data-music-playback-toggle]");
      const miniOpen = page.locator(".music-mobile-mini-open");
      await miniOpen.focus();
      await page.evaluate(() => {
        window.__previousPlaybackToggle = document.querySelector("[data-music-playback-toggle]");
        window.__keptPlaybackMini = document.querySelector(".music-mobile-mini-open");
        window.__keptPlaybackAudio = __musicListFixture.audio();
      });
      const before = await measurePlaybackTicks(page);
      await settleStartup(group);
      assert.equal(await page.evaluate(() => !__previousPlaybackToggle.isConnected
        && __keptPlaybackMini === document.activeElement && __keptPlaybackAudio === __musicListFixture.audio()), true,
      "late smart catalogue replaces the header while preserving the focused mini player and attached audio");
      const after = await measurePlaybackTicks(page);
      console.log(`MEASURE Android music home playback ticks: ${JSON.stringify({ before, after })}`);

      assert.deepEqual(before.toggle, ["暂停", false]);
      assert.deepEqual(after.toggle, ["暂停", false]);
      await toggle.press("Enter");
      assert.equal(await toggle.textContent(), "继续");
      assert.equal(await page.evaluate(() => __previousPlaybackToggle.textContent), "暂停", "retired button must not receive playback updates");
      assert.equal(await page.locator(".music-mobile-mini-player").evaluate(player => player.classList.contains("is-playing")), false);
      await toggle.press("Space");
      assert.equal(await toggle.textContent(), "暂停");
      assert.equal(await toggle.evaluate(button => button === document.activeElement), true);
      assertPlaybackTickControls(before);
      assertPlaybackTickControls(after);
    } finally { await closeStartup(group); }
  });
}

async function closeStartup(group) { group.primary.release(); group.smart.release(); group.playlists.release(); group.detail?.release(); await group.page.close(); }
async function settleStartup(group) { group.smart.release(); group.playlists.release(); group.detail?.release(); await group.page.evaluate(() => __startupTask); await frames(group.page); }
async function snapshotStartup(page) {
  await page.evaluate(() => {
    const f = __musicListFixture; f.state.current = f.state.data.tracks[0]; f.audio().paused = false; f.audio().currentTime = 37; f.render();
  }); await frames(page);
  await page.evaluate(() => { snapshot(); document.querySelector('[data-track-id="T8"]').focus(); window.scrollTo(0, 400); window.__startupAudio = __musicListFixture.audio(); __created = 0; __shellCalls.length = 0; }); await frames(page);
}
async function startupSnapshot(page) {
  return page.evaluate(() => ({ row: __row.isConnected, mini: __mini.isConnected, focused: document.activeElement?.dataset.trackId || "", scroll: scrollY, sameAudio: __startupAudio === __musicListFixture.audio(), time: __musicListFixture.audio().currentTime, paused: __musicListFixture.audio().paused, rows: document.querySelectorAll('.music-mobile-list .music-mobile-track').length, current: __musicListFixture.state.current?.id, created: __created, calls: __shellCalls.slice() }));
}
async function verifyRejectedProgressResume() {
  await run("playback resume: ignored write cannot override the real detail response", async () => {
    const page = await newPage();
    const wrote = deferred(), release = deferred();
    const progressPath = "/api/music/tracks/T1/progress";
    let detail;
    try {
      await seed(page, 2);
      await page.evaluate(() => __musicListFixture.open("T1"));
      await frames(page);
      await page.route(url => url.pathname === progressPath, async route => {
        if (route.request().postDataJSON().positionMs !== 64000) return route.continue();
        wrote.resolve();
        await release.promise;
        return route.fulfill({ json: { ok: true, progressApplied: false, track: track(1, { positionMs: 42000 }) } });
      });
      await page.evaluate(() => {
        __musicListFixture.audio().currentTime = 64;
        return __musicListFixture.open("T2");
      });
      await bounded(wrote.promise, "the outgoing position must reach the real progress route");
      detail = hold(url => url.pathname === "/api/music/tracks/T1", { track: track(1, { positionMs: 42000 }), lyrics: [] });
      await page.evaluate(() => { window.__resumeOpen = __musicListFixture.open("T1"); });
      await requested(detail);
      const receipt = page.waitForResponse(response => new URL(response.url()).pathname === progressPath && response.request().postDataJSON().positionMs === 64000);
      release.resolve();
      await (await receipt).finished();
      await frames(page);
      detail.release();
      await page.evaluate(() => window.__resumeOpen);
      await frames(page);
      assert.deepEqual(await page.evaluate(() => [__musicListFixture.state.current?.id, __musicListFixture.audio().currentTime]), ["T1", 42]);
    } finally { release.resolve(); detail?.release(); await page.close(); }
  });
}

async function verifyStartupPlayback() {
  const selected = track(50);
  const cases = [
    { name: "explicit track", params: { mode: "library", dashboard: "0", trackId: selected.id } },
    { name: "saved queue", savedPlayback: { key: "playbackQueue", value: { currentTrackId: selected.id, queue: [track(51), selected, track(52)] } } },
    { name: "last track", savedPlayback: { key: "lastTrack", value: { trackId: selected.id, track: selected } } }
  ];
  for (const scenario of cases) await run(`startup playback: ${scenario.name} prepares audio during side catalogue requests`, async () => {
    const primary = hold(url => url.pathname === "/api/music/tracks", data(80));
    const smart = hold(url => url.pathname === "/api/music/smart-playlists", auxiliarySmart);
    const playlists = hold(url => url.pathname === "/api/music/playlists", auxiliaryPlaylists);
    const isSelectedDetail = value => new URL(value, base).pathname === `/api/music/tracks/${selected.id}`;
    const firstRequest = requests.length;
    const page = await newPage({ waitReady: false, params: scenario.params || { mode: "library" }, savedPlayback: scenario.savedPlayback });
    let timer;
    try {
      await Promise.all([requested(primary), requested(smart), requested(playlists)]);
      const started = performance.now();
      const measureSideReplies = measureStartupPlayback && new Promise(resolve => {
        timer = setTimeout(() => {
          const detailsBeforeSides = requests.slice(firstRequest).filter(isSelectedDetail).length;
          smart.release(); playlists.release();
          resolve(detailsBeforeSides);
        }, 600);
      });
      primary.release();
      await page.waitForFunction(id => __musicListFixture.state.current?.id === id && __musicListFixture.audio().src.startsWith("blob:"), selected.id, { timeout: 5000 });
      const audioReadyMs = performance.now() - started;
      const readyBeforeSides = await page.evaluate(() => !window.__ready && !__musicListFixture.state.playlists.length && !__musicListFixture.state.smartPlaylists.length);
      const detailsBeforeSides = measureStartupPlayback ? await measureSideReplies : requests.slice(firstRequest).filter(isSelectedDetail).length;
      smart.release(); playlists.release();
      await page.evaluate(() => __startupTask);
      assert.match(await page.locator(".music-mobile-mini-text").innerText(), /Synthetic Track 50/);
      assert.equal(requests.slice(firstRequest).filter(isSelectedDetail).length, 1, "startup must request the song once");
      assert.equal(await page.evaluate(() => __musicListFixture.audio().paused), true);
      assert.deepEqual(await page.evaluate(() => [__musicListFixture.state.smartPlaylists[0]?.id, __musicListFixture.state.playlists[0]?.id]), ["S-late", "P-late"]);
      if (scenario.name === "saved queue") {
        assert.deepEqual(await page.evaluate(() => __musicListFixture.state.queue.map(item => item.id)), ["T51", "T50", "T52"]);
      }
      if (!measureStartupPlayback) {
        assert.equal(detailsBeforeSides, 1, "song detail must start while both catalogue replies are held");
        assert.equal(readyBeforeSides, true, "audio must be ready while both catalogue replies are held");
      }
      console.log(JSON.stringify({ mode: "startup-playback", case: scenario.name, detailsBeforeSides, readyBeforeSides, audioReadyMs: Math.round(audioReadyMs) }));
    } finally {
      clearTimeout(timer); primary.release(); smart.release(); playlists.release(); await page.close();
    }
  });
}
async function verifyStartupCatalogue() {
  for (const [count, error] of [[80, ""], [1000, ""], [80, "controlled side failure"]]) await run(`startup ${count}: primary first, side ${error ? "failure" : "success"} keeps rows/focus/player`, async () => {
    const group = await heldStartup({ body: data(count), error }); try {
      const { page } = group; const initialCalls = await page.evaluate(() => __shellCalls.slice());
      await snapshotStartup(page); const before = await startupSnapshot(page); await page.waitForTimeout(200);
      group.smart.release(); await page.waitForTimeout(30); await frames(page); const afterSmart = await startupSnapshot(page);
      if (legacyAuxiliary) console.log(JSON.stringify({ mode: "legacy-side-refresh", count, before, afterSmart }));
      assert.deepEqual(afterSmart, before, "smart catalogue must not rebuild the primary rows or player");
      await settleStartup(group); assert.deepEqual(await startupSnapshot(page), before, "playlist catalogue must preserve the mounted primary view");
      assert.equal(await page.evaluate(() => __shellCalls.length), 0);
      assert.deepEqual(await page.evaluate(() => ({ smart: __musicListFixture.state.smartPlaylists.map(item => item.id), playlists: __musicListFixture.state.playlists.map(item => item.id) })), error ? { smart: [], playlists: [] } : { smart: ["S-late"], playlists: ["P-late"] });
      console.log(JSON.stringify({ mode: "startup-side-refresh", count, error: Boolean(error), initialCalls, auxiliaryCalls: 0, rowsRetained: count }));
    } finally { await closeStartup(group); }
  });
  await run("home side catalogues update their cards without replacing launcher/player", async () => {
    const smartBody = { smartPlaylists: [{ ...auxiliarySmart.smartPlaylists[0], id: "topplayed" }], summary: { ...summary, recent: [track(901)], totals: { ...summary.totals, tracks: 777 } } };
    const group = await heldStartup({ params: { mode: "library" }, smartBody }); try {
      const { page } = group; await page.evaluate(() => { window.__homeLauncher = document.querySelector('.music-mobile-home-search'); window.__homeMini = document.querySelector('.music-mobile-mini-player'); __shellCalls.length = 0; });
      await settleStartup(group);
      assert.match(await page.locator('.music-mobile-smart').innerText(), /Late Smart/); assert.match(await page.locator('.music-mobile-playlists').innerText(), /Late Playlist/);
      assert.match(await page.locator('.music-mobile-recent').innerText(), /Synthetic Track 901/);
      assert.equal(await page.evaluate(() => __homeLauncher.isConnected && __homeMini.isConnected && __shellCalls.length === 0), true);
    } finally { await closeStartup(group); }
  });
  await run("collection language sidebar updates without replacing artist rows/player", async () => {
    const body = data(0, 0, { artists: Array.from({ length: 80 }, (_, index) => ({ id: `artist-${index}`, name: `Artist ${index}`, albumCount: 2, trackCount: 10 })), total: 80 });
    const smartBody = { ...auxiliarySmart, summary: { ...summary, languages: [{ name: "Late language", artistCount: 80, albumCount: 40 }] } };
    const group = await heldStartup({ params: { mode: "artists" }, body, smartBody }); try {
      const { page } = group; await page.evaluate(() => { window.__artist = document.querySelector('.music-mobile-collection-artist-row'); window.__collectionMini = document.querySelector('.music-mobile-mini-player'); __shellCalls.length = 0; });
      await settleStartup(group); assert.match(await page.locator('.music-mobile-collection-languages').innerText(), /Late language/);
      assert.equal(await page.evaluate(() => __artist.isConnected && __collectionMini.isConnected && __shellCalls.length === 0), true); assert.equal(await page.locator('.music-mobile-collection-artist-row').count(), 80);
    } finally { await closeStartup(group); }
  });
  for (const kind of ["smart", "playlist"]) for (const primaryMetadata of [false, true]) await run(`${kind} detail: ${primaryMetadata ? "primary metadata wins" : "side fallback metadata refreshes"} without rebuilding rows`, async () => {
    const smart = kind === "smart", id = smart ? "S-late" : "P-late", key = smart ? "smartPlaylist" : "playlist";
    const body = data(80, 0, primaryMetadata ? { [key]: { id, name: "Primary Metadata", description: "Authoritative primary description" } } : {});
    const group = await heldStartup({ params: smart ? { mode: "smart", smartId: id } : { mode: "playlist", playlistId: id }, body }); try {
      const { page } = group, selector = smart ? ".music-mobile-auto-hero" : ".music-mobile-playlist-hero";
      await page.evaluate(selector => { snapshot(); window.__hero = document.querySelector(selector); __shellCalls.length = 0; }, selector);
      await settleStartup(group); assert.match(await page.locator(selector).innerText(), primaryMetadata ? /Primary Metadata/ : smart ? /Late Smart/ : /Late Playlist/);
      assert.equal(await page.evaluate(() => __row.isConnected && __mini.isConnected && __shellCalls.length === 0), true);
      if (primaryMetadata) assert.equal(await page.evaluate(() => __hero.isConnected), true);
    } finally { await closeStartup(group); }
  });
  await run("visible playlist picker refresh keeps dialog/list/fullplayer and audio mounted", async () => {
    const group = await heldStartup(); try {
      const { page } = group; await page.evaluate(() => {
        const f = __musicListFixture; f.state.current = f.state.data.tracks[0]; f.state.fullscreen = true; f.state.playlistSheetOpen = true; f.audio().paused = false; f.audio().currentTime = 37; f.render();
        snapshot(); window.__picker = document.querySelector('.music-mobile-playlist-sheet'); window.__pickerList = __picker.querySelector('.music-mobile-queue-list'); window.__fullPlayer = document.querySelector('.music-mobile-full-player'); window.__startupAudio = f.audio(); __shellCalls.length = 0;
      }); await frames(page);
      await settleStartup(group); assert.match(await page.locator('.music-mobile-playlist-sheet .music-mobile-queue-list').innerText(), /Late Playlist/);
      assert.deepEqual(await page.evaluate(() => ({ row: __row.isConnected, mini: __mini.isConnected, picker: __picker.isConnected, list: __pickerList.isConnected, fullPlayer: __fullPlayer.isConnected, calls: __shellCalls.length, sameAudio: __startupAudio === __musicListFixture.audio(), time: __startupAudio.currentTime, paused: __startupAudio.paused })), { row: true, mini: true, picker: true, list: true, fullPlayer: true, calls: 0, sameAudio: true, time: 37, paused: false });
    } finally { await closeStartup(group); }
  });
  await run("mounted search accepts matching side playlists while preserving input focus", async () => {
    const group = await heldStartup({ params: { mode: "library", query: "Late", searchScope: "songs" } }); try {
      const { page } = group; await page.evaluate(() => { __musicListFixture.state.searchScope = "playlists"; __musicListFixture.render(); }); await frames(page);
      await page.locator('.music-mobile-search-input').focus(); await page.evaluate(() => { window.__input = document.querySelector('.music-mobile-search-input'); __shellCalls.length = 0; });
      await settleStartup(group); assert.match(await page.locator('.music-mobile-search-playlist-list').innerText(), /Late Playlist/);
      assert.equal(await page.evaluate(() => __input.isConnected && document.activeElement === __input && __shellCalls.length === 0), true);
    } finally { await closeStartup(group); }
  });
  for (const intent of ["navigation", "deactivate", "url"]) for (const error of ["", "obsolete side error"]) await run(`old startup side ${error ? "error" : "success"} ignored after ${intent}`, async () => {
    const group = await heldStartup({ params: { mode: "library", dashboard: "0", trackId: "T999" }, error, ignoreAbort: true }); try {
      const { page } = group;
      if (intent === "deactivate") await page.evaluate(() => __fixtureLeave());
      else {
        if (intent === "url") await page.evaluate(() => { __fixtureActiveUrl = __fixtureAlternateUrl; });
        const origin = intent === "url" ? alternateBase : base;
        const smart = hold(url => url.origin === origin && url.pathname === "/api/music/smart-playlists", { smartPlaylists: [{ id: "S-new", name: "Current Smart" }] });
        const playlists = hold(url => url.origin === origin && url.pathname === "/api/music/playlists", { playlists: [{ id: "P-new", name: "Current Playlist" }] });
        await page.evaluate(() => { window.__newStartup = __fixtureRoute({ mode: "library", dashboard: "0", favorite: "1" }); });
        await Promise.all([requested(smart), requested(playlists)]); smart.release(); playlists.release(); await page.evaluate(() => __newStartup); await frames(page);
      }
      const read = () => page.evaluate(() => ({ smart: __musicListFixture.state.smartPlaylists.map(item => item.id), playlists: __musicListFixture.state.playlists.map(item => item.id), status: __musicListFixture.state.status, loading: __musicListFixture.state.loading, rows: document.querySelectorAll('.music-mobile-track').length, title: document.querySelector('#viewTitle').textContent, current: __musicListFixture.state.current?.id }));
      const before = await read(), count = requests.filter(key => /^\/api\/music\/tracks\/T999/.test(key)).length;
      await page.evaluate(() => { window.__keptRow = document.querySelector('.music-mobile-track'); window.__keptMini = document.querySelector('.music-mobile-mini-player'); __shellCalls.length = 0; });
      await settleStartup(group); assert.deepEqual(await read(), before);
      assert.equal(await page.evaluate(() => __keptRow.isConnected && __keptMini.isConnected && __shellCalls.length === 0), true);
      assert.equal(requests.filter(key => /^\/api\/music\/tracks\/T999/.test(key)).length, count, "old track continuation must not retry its detail GET");
    } finally { await closeStartup(group); }
  });
  await run("new user selection during held startup ignores a late deep-link detail", async () => {
    const group = await heldStartup({ params: { mode: "library", dashboard: "0", trackId: "T999" }, ignoreAbort: true });
    const detail = hold(url => url.pathname === "/api/music/tracks/T2", { track: track(2), lyrics: { lines: [] } }); try {
      const { page } = group; await page.locator('[data-track-id="T2"]').click(); await requested(detail);
      const reads = requests.filter(key => /^\/api\/music\/tracks\/T999/.test(key)).length;
      await settleStartup(group); assert.equal(await page.evaluate(() => __musicListFixture.state.loading), true, "old continuation cannot clear a newer pending selection");
      assert.equal(requests.filter(key => /^\/api\/music\/tracks\/T999/.test(key)).length, reads);
      detail.release(); await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.audio().paused);
    } finally { detail.release(); await closeStartup(group); }
  });
  for (const error of ["", "obsolete primary error"]) await run(`primary late ${error ? "error" : "success"} preserves a newer pending selection and its queue`, async () => {
    const page = await newPage(), primary = hold(url => url.pathname === "/api/music/tracks" && url.searchParams.get("favorite") === "1", data(80, 100), error);
    const detail = hold(url => url.pathname === "/api/music/tracks/T2", { track: track(2), lyrics: { lines: [] } });
    try {
      await page.evaluate(() => { window.__newStartup = __fixtureRoute({ mode: "library", dashboard: "0", favorite: "1" }); }); await requested(primary);
      await page.locator('[data-track-id="T2"]').click(); await requested(detail); await frames(page);
      const read = () => page.evaluate(() => ({ loading: __musicListFixture.state.loading, status: __musicListFixture.state.status, queue: __musicListFixture.state.queue.map(item => item.id), rows: [...document.querySelectorAll('.music-mobile-list .music-mobile-track')].map(item => item.dataset.trackId), current: __musicListFixture.state.current?.id || "" }));
      const before = await read(); assert.equal(before.loading, true); assert.equal(before.queue[0], "T1");
      await page.evaluate(() => { snapshot(); __shellCalls.length = 0; });
      primary.release(); await page.evaluate(() => __newStartup); await frames(page); assert.deepEqual(await read(), before);
      assert.equal(await page.evaluate(() => __row.isConnected && __mini.isConnected && __shellCalls.length === 0), true);
      detail.release(); await page.waitForFunction(() => __musicListFixture.state.current?.id === "T2" && !__musicListFixture.audio().paused);
    } finally { primary.release(); detail.release(); await page.close(); }
  });
  for (const [kind, error] of [["smart", "obsolete refresh error"], ["playlists", ""]]) await run(`same-kind ${kind} refresh retains latest response after old ${error ? "error" : "success"}`, async () => {
    const page = await newPage({ ignoreAbort: true }); const endpoint = kind === "smart" ? "/api/music/smart-playlists" : "/api/music/playlists", field = kind === "smart" ? "smartPlaylists" : "playlists";
    const old = hold(url => url.pathname === endpoint, { [field]: [{ id: "old", name: "Old" }] }, error), latest = hold(url => url.pathname === endpoint, { [field]: [{ id: "latest", name: "Latest" }] });
    try {
      await page.evaluate(kind => { window.__oldRefresh = __musicListFixture.side(kind); }, kind); await requested(old);
      await page.evaluate(kind => { window.__latestRefresh = __musicListFixture.side(kind); }, kind); await requested(latest); latest.release(); await page.evaluate(() => __latestRefresh);
      old.release(); await page.evaluate(() => __oldRefresh); assert.deepEqual(await page.evaluate(field => __musicListFixture.state[field].map(item => item.id), field), ["latest"]);
    } finally { old.release(); latest.release(); await page.close(); }
  });
}

async function searchOverviewSnapshot(page) {
  return page.evaluate(() => ({
    overview: __musicListFixture.state.searchOverview,
    row: __overviewRow.isConnected,
    input: __overviewInput.isConnected,
    inputFocused: document.activeElement === __overviewInput,
    mini: __overviewMini?.isConnected ?? null,
    sameAudio: __overviewAudio === __musicListFixture.audio(),
    current: __musicListFixture.state.current?.id,
    queue: __musicListFixture.state.queue.map(item => item.id),
    time: __overviewAudio.currentTime,
    paused: __overviewAudio.paused,
    rows: document.querySelectorAll('.music-mobile-list .music-mobile-track').length,
    created: __created
  }));
}

async function snapshotSearchOverview(page) {
  await page.locator('.music-mobile-search-input').focus();
  await page.evaluate(() => {
    window.__overviewRow = document.querySelector('.music-mobile-list .music-mobile-track');
    window.__overviewInput = document.querySelector('.music-mobile-search-input');
    window.__overviewMini = document.querySelector('.music-mobile-mini-player');
    window.__overviewAudio = __musicListFixture.audio();
    __created = 0;
  });
  return searchOverviewSnapshot(page);
}

async function prepareSearchOverview(page, query) {
  await page.evaluate(query => {
    const f = __musicListFixture;
    f.state.current = f.state.data.tracks[0]; f.state.searchScope = 'songs';
    f.audio().paused = false; f.audio().currentTime = 37; f.render();
    window.__oldOverviewSearch = f.search(query);
  }, query);
}

async function verifySearchOverviewOwnership() {
  const artists = name => ({ artists: [{ id: name, name, trackCount: 3, albumCount: 1 }], total: 1 });
  const emptyAlbums = { albums: [], total: 0 };
  for (const ignoreAbort of [false, true]) for (const error of ["", "obsolete overview error"]) await run(`same-query overview ignores ${ignoreAbort ? "ignored-abort" : "normal-abort"} old ${error ? "503" : "success"}`, async () => {
    const page = await newPage({ ignoreAbort });
    const matches = endpoint => url => url.pathname === endpoint && url.searchParams.get('q') === 'Repeat';
    const oldArtist = hold(matches('/api/music/artists'), artists('Old Artist'), error);
    const oldAlbum = hold(matches('/api/music/albums'), emptyAlbums, error);
    let latestPrimary, latestArtist, latestAlbum;
    try {
      await prepareSearchOverview(page, 'Repeat');
      await Promise.all([requested(oldArtist), requested(oldAlbum)]);
      latestPrimary = hold(matches('/api/music/tracks'), data(80));
      latestArtist = hold(matches('/api/music/artists'), artists('Latest Artist'));
      latestAlbum = hold(matches('/api/music/albums'), emptyAlbums);
      await page.evaluate(() => { window.__latestOverviewSearch = __musicListFixture.search('Repeat'); });
      await requested(latestPrimary);
      if (!ignoreAbort) {
        // Normal abort rejects both old requests while the newer primary is held.
        // Those rejections must not clear the newer overview's loading state.
        await page.evaluate(() => __oldOverviewSearch);
        assert.deepEqual(await page.evaluate(() => __musicListFixture.state.searchOverview), {
          loading: true, artists: [], albums: [], artistTotal: 0, albumTotal: 0, error: ''
        });
      }
      latestPrimary.release(); await Promise.all([requested(latestArtist), requested(latestAlbum)]);
      latestArtist.release(); latestAlbum.release(); await page.evaluate(() => __latestOverviewSearch); await frames(page);
      const before = await snapshotSearchOverview(page);
      assert.equal(before.overview.artists[0]?.name, 'Latest Artist'); assert.equal(before.overview.error, '');
      oldArtist.release(); oldAlbum.release(); await page.evaluate(() => __oldOverviewSearch); await frames(page);
      assert.deepEqual(await searchOverviewSnapshot(page), before, "an old classification response must preserve the newer results, mounted rows, focus and player");
    } finally {
      for (const gate of [oldArtist, oldAlbum, latestPrimary, latestArtist, latestAlbum]) gate?.release();
      await page.close();
    }
  });
  for (const error of ["", "obsolete server overview error"]) await run(`old server overview ${error ? "503" : "success"} keeps the new server search mounted`, async () => {
    const page = await newPage({ ignoreAbort: true });
    const matches = endpoint => url => url.origin === base && url.pathname === endpoint && url.searchParams.get('q') === 'Server';
    const oldArtist = hold(matches('/api/music/artists'), artists('Old Server Artist'), error);
    const oldAlbum = hold(matches('/api/music/albums'), emptyAlbums, error);
    try {
      await prepareSearchOverview(page, 'Server'); await Promise.all([requested(oldArtist), requested(oldAlbum)]);
      // The host changes its server URL and renders the same music module. Its
      // route signal changes; the mounted search has a separate, un-aborted signal.
      await page.evaluate(() => {
        __fixtureActiveUrl = __fixtureAlternateUrl;
        return __fixtureRoute({ mode: 'library', dashboard: '0', query: 'Server', searchScope: 'songs' });
      }); await frames(page);
      const before = await snapshotSearchOverview(page);
      assert.deepEqual(before.overview.artists, []); assert.equal(before.overview.error, '');
      oldArtist.release(); oldAlbum.release(); await page.evaluate(() => __oldOverviewSearch); await frames(page);
      assert.deepEqual(await searchOverviewSnapshot(page), before, "the previous server's classification must not write into this search");
    } finally { oldArtist.release(); oldAlbum.release(); await page.close(); }
  });
  await run("current overview retains its successful classification when the other endpoint fails", async () => {
    const page = await newPage();
    const artist = hold(url => url.pathname === '/api/music/artists' && url.searchParams.get('q') === 'Partial', artists('Available Artist'));
    const album = hold(url => url.pathname === '/api/music/albums' && url.searchParams.get('q') === 'Partial', null, 'current album failure');
    try {
      await prepareSearchOverview(page, 'Partial'); await Promise.all([requested(artist), requested(album)]);
      artist.release(); album.release(); await page.evaluate(() => __oldOverviewSearch);
      assert.deepEqual(await page.evaluate(() => __musicListFixture.state.searchOverview), {
        loading: false, artists: artists('Available Artist').artists, albums: [], artistTotal: 1, albumTotal: 0, error: ''
      });
    } finally { artist.release(); album.release(); await page.close(); }
  });
}
