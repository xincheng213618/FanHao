import { progressUpdatedTime } from "../../../../../public/modules/fanhao/work-progress-time.js";

const MAX_CACHED_UNFINISHED_IDS = 65_536;

export function normalizeVideoProgressOrder(value) {
  if (typeof value?.sessionId !== "string" || !/^[a-f0-9]{32}$/i.test(value.sessionId)
    || !Number.isSafeInteger(value.sequence) || value.sequence < 1) return null;
  return { sessionId: value.sessionId.toLowerCase(), sequence: value.sequence };
}

export function createPlaybackProgressService({
  getLibrary,
  getLibraryRevision = (library) => library.scannedAt,
  publicFavoriteFolders,
  publicFavoriteSummary,
  recentWatchedDays,
  userState,
  getUserState = () => userState,
  userStateService
}) {
  let historyCache = null;
  let unfinishedOrderCache = null;
  let progressRevision = 0;
  let workProgressCache = new WeakMap();
  let workProgressCacheProgress = null;
  let workProgressCacheRevision = -1;
  const pendingProgressReads = new Map();

  function getVideoProgress(videoId, work = null) {
    return publicVideoProgress(videoId, getUserState().progress[videoId]);
  }

  function validVideoProgress(progress) {
    return progress && Number.isFinite(progress.position) && Number.isFinite(progress.duration) && progress.duration > 0;
  }

  function publicVideoProgress(videoId, progress) {
    if (!validVideoProgress(progress)) return null;

    const percent = Math.max(0, Math.min(100, (progress.position / progress.duration) * 100));
    return {
      videoId,
      workId: progress.workId || null,
      position: progress.position,
      duration: progress.duration,
      percent,
      updatedAt: progress.updatedAt || null
    };
  }

  function getWorkProgress(work) {
    ensureWorkProgressCache();
    if (workProgressCache.has(work)) return workProgressCache.get(work);

    let latest = null;
    let latestId, latestTime;
    for (const video of work.videos || []) {
      const id = video.id;
      const row = workProgressCacheProgress[id];
      if (!validVideoProgress(row)) continue;
      if (latest) {
        // Single-file works need no timestamp parsing to choose a file.
        latestTime ??= progressUpdatedTime(latest);
        const time = progressUpdatedTime(row);
        if (time <= latestTime) continue;
        latestTime = time;
      }
      latest = row;
      latestId = id;
    }
    const progress = latest && publicVideoProgress(latestId, latest);
    workProgressCache.set(work, progress);
    return progress;
  }

  function ensureWorkProgressCache() {
    const userState = getUserState();
    const revision = currentProgressRevision();
    if (workProgressCacheProgress === userState.progress && workProgressCacheRevision === revision) return;
    workProgressCache = new WeakMap();
    workProgressCacheProgress = userState.progress;
    workProgressCacheRevision = revision;
  }

  function currentProgressRevision() {
    return `${userStateService?.revision?.() || ""}:${progressRevision}`;
  }

  function recentUnfinishedVideoProgress(matchesVideo, limit = 0, options = {}) {
    const source = getUserState().progress || {};
    const bounded = Number.isSafeInteger(limit) && limit > 0;
    const orderLimit = bounded && !options.acceptInOrder ? limit : 0;
    const ids = unfinishedVideoOrder(source, matchesVideo, orderLimit, options);
    // Multiple recent episodes can occupy a single shelf slot. Select in
    // timestamp order before projecting progress or applying the display cap.
    const selected = [];
    for (const videoId of ids) {
      if (options.acceptInOrder && !options.acceptInOrder(videoId)) continue;
      selected.push(publicVideoProgress(videoId, source[videoId]));
      if (bounded && selected.length === limit) break;
    }
    return selected;
  }

  function unfinishedVideoOrder(source, matchesVideo, limit, { getCatalog, filterKey }) {
    if (!getCatalog) return orderedUnfinishedVideoIds(source, matchesVideo, limit);
    const revision = currentProgressRevision();
    if (unfinishedOrderCache && (unfinishedOrderCache.source !== source || unfinishedOrderCache.revision !== revision
        || unfinishedOrderCache.catalog !== getCatalog())) unfinishedOrderCache = null;
    const cached = unfinishedOrderCache?.orders.get(filterKey);
    if (cached && (!cached.limit || (limit && cached.limit >= limit))) return cached.ids;

    // Cache only IDs under the current account and catalogue snapshots.
    // Live metadata can change series grouping independently of either.
    const ids = orderedUnfinishedVideoIds(source, matchesVideo, limit);
    if (ids.length && ids.length <= MAX_CACHED_UNFINISHED_IDS) {
      unfinishedOrderCache ||= { source, revision, catalog: getCatalog(), orders: new Map() };
      unfinishedOrderCache.orders.set(filterKey, { ids, limit });
    }
    return ids;
  }

  function orderedUnfinishedVideoIds(source, matchesVideo, limit) {
    const rows = [];
    for (const videoId of Object.keys(source)) {
      const row = source[videoId];
      if (!(row?.position > 5 && row.position < row.duration) || !matchesVideo(videoId) || !validVideoProgress(row)) continue;
      const time = progressUpdatedTime(row);
      if (!limit) {
        rows.push({ videoId, time });
        continue;
      }
      if (rows.length === limit && rows.at(-1).time >= time) continue;

      // Equal timestamps retain their original enumeration order.
      let first = 0;
      let end = rows.length;
      while (first < end) {
        const middle = Math.floor((first + end) / 2);
        if (rows[middle].time >= time) first = middle + 1;
        else end = middle;
      }
      if (rows.length === limit) rows.pop();
      rows.splice(first, 0, { videoId, time });
    }
    if (!limit) rows.sort((left, right) => right.time - left.time);
    return rows.map(({ videoId }) => videoId);
  }

  function progressWork(videoId, progress, firstWorkForVideo) {
    const library = getLibrary();
    if (progress?.workId && library.worksById.has(progress.workId)) {
      return library.worksById.get(progress.workId);
    }

    const file = library.filesById.get(videoId);
    if (!file || file.type !== "video") return null;
    return firstWorkForVideo(videoId);
  }

  function historyEntries(options = {}) {
    return selectHistoryEntries(options).entries;
  }

  function historySnapshot(options = {}) {
    return selectHistoryEntries(options, true);
  }

  function selectHistoryEntries(options, timed = false) {
    const days = Number(options.days || 0);
    const observedAt = days > 0 || timed ? Date.now() : 0;
    const windowMs = days * 24 * 60 * 60 * 1000;
    const cutoff = days > 0 ? observedAt - windowMs : 0;
    const cache = cachedHistory();
    const { entries } = cache;
    if (!cache.ordered) {
      entries.sort(compareHistoryEntries);
      cache.ordered = true;
    }
    // In newest-first order the entire time window is a contiguous prefix.
    const count = countRecentHistory(cache, cutoff);
    const limit = Number(options.limit || 0);
    // The source is ordered newest first. Expire on the first source member
    // leaving, even if a later filter or limit hides it. The legacy zero-cutoff
    // branch includes every entry and can change on the very next clock tick.
    let expiresAt = Infinity;
    if (days > 0) {
      if (cutoff === 0) expiresAt = observedAt;
      else if (count) expiresAt = entries[count - 1].updatedTime + windowMs;
      // Approaching the zero-cutoff tick can temporarily re-include older rows.
      // Date.now uses integer milliseconds; never reuse across that special tick.
      if (observedAt < windowMs) expiresAt = Math.min(expiresAt, Math.ceil(windowMs) - 1);
    }
    return { entries: entries.slice(0, limit > 0 ? Math.min(count, limit) : count), observedAt, expiresAt };
  }

  function compareHistoryEntries(left, right) {
    return right.updatedTime - left.updatedTime
      || String(right.updatedAt || "").localeCompare(String(left.updatedAt || ""));
  }

  function latestHistoryEntry(cache) {
    if (cache.ordered) return cache.entries[0];
    if (cache.latest !== undefined) return cache.latest;
    let latest = cache.entries[0] || null;
    for (let index = 1; index < cache.entries.length; index += 1) {
      const entry = cache.entries[index];
      if (compareHistoryEntries(entry, latest) < 0) latest = entry;
    }
    cache.latest = latest;
    return latest;
  }

  function countRecentHistory(cache, cutoff) {
    const { entries, recent } = cache;
    if (!cutoff) return entries.length;
    // Reuse the count through the oldest included timestamp, accounting for
    // clock rollback and leaving an entry included at its exact boundary.
    if (recent && cutoff >= recent.cutoff && cutoff <= recent.oldest) return recent.count;

    let count = 0;
    let oldest = Infinity;
    if (cache.ordered) {
      let end = entries.length;
      while (count < end) {
        const middle = count + Math.floor((end - count) / 2);
        if (entries[middle].updatedTime >= cutoff) count = middle + 1;
        else end = middle;
      }
      if (count) oldest = entries[count - 1].updatedTime;
    } else {
      for (const entry of entries) {
        const time = entry.updatedTime;
        if (!(time >= cutoff)) continue;
        count += 1;
        if (time < oldest) oldest = time;
      }
    }
    cache.recent = { cutoff, oldest, count };
    return count;
  }

  function cachedHistory() {
    const library = getLibrary();
    const libraryRevision = getLibraryRevision(library);
    const userState = getUserState();
    const progress = userState.progress || {};
    const revision = currentProgressRevision();
    if (
      historyCache?.library === library
      && historyCache.libraryRevision === libraryRevision
      && historyCache.progress === progress
      && historyCache.revision === revision
    ) {
      return historyCache;
    }

    const byWorkId = new Map();
    const progressKeys = Object.keys(progress);
    const firstOwners = new Map();
    let progressVideoIds = null;
    let ownerIterator = null;
    let ownerWork = null;
    let ownerVideos = null;
    let ownerVideoIndex = 0;
    let ownerVideoLength = 0;
    let ownerScanDone = false;
    let legacyOwnerScan = false;

    function legacyFirstWorkForVideo(videoId) {
      for (const work of library.worksById.values()) {
        if ((work.videos || []).some((video) => video.id === videoId)) return work;
      }
      return null;
    }

    // Share only the scanned prefix of this rebuild; a match still stops at
    // the same video as the former per-entry search.
    function firstWorkForVideo(videoId) {
      if (legacyOwnerScan) return legacyFirstWorkForVideo(videoId);
      if (firstOwners.has(videoId)) return firstOwners.get(videoId);
      if (ownerScanDone) return null;
      if (!ownerIterator) {
        progressVideoIds = new Set(progressKeys);
        ownerIterator = library.worksById.values();
      }

      for (;;) {
        if (!ownerVideos || ownerVideoIndex >= ownerVideoLength) {
          const next = ownerIterator.next();
          if (next.done) {
            ownerScanDone = true;
            return null;
          }
          ownerWork = next.value;
          ownerVideos = ownerWork.videos || [];
          if (!Array.isArray(ownerVideos) || ownerVideos.some !== Array.prototype.some) {
            legacyOwnerScan = true;
            return legacyFirstWorkForVideo(videoId);
          }
          ownerVideoIndex = 0;
          ownerVideoLength = ownerVideos.length;
        }

        while (ownerVideoIndex < ownerVideoLength) {
          const index = ownerVideoIndex++;
          if (!(index in ownerVideos)) continue;
          const id = ownerVideos[index].id;
          if (progressVideoIds.has(id) && !firstOwners.has(id)) firstOwners.set(id, ownerWork);
          if (id === videoId) return firstOwners.get(id);
        }
      }
    }

    let eagerOrder = false;
    for (const [videoId, progressRow] of Object.entries(progress)) {
      const updatedTime = progressUpdatedTime(progressRow);
      const work = progressWork(videoId, progressRow, firstWorkForVideo);
      if (!work) continue;

      const existing = byWorkId.get(work.id);
      if (!existing || updatedTime > existing.updatedTime) {
        const updatedAt = progressRow?.updatedAt || "";
        eagerOrder ||= typeof updatedAt !== "string";
        byWorkId.set(work.id, {
          work,
          updatedAt,
          updatedTime
        });
      }
    }

    // Summary requests only need scalar counts and the newest entry. Keep
    // legacy timestamp coercion on its original sort path for non-strings.
    const entries = [...byWorkId.values()];
    if (eagerOrder) entries.sort(compareHistoryEntries);
    historyCache = { entries, ordered: eagerOrder, library, libraryRevision, progress, revision };
    return historyCache;
  }

  function historyWorks(options = {}) {
    return historyEntries(options).map((item) => item.work);
  }

  function persistVideoProgress(userState, videoId, next) {
    const progress = userState.progress;
    const hadPrevious = Object.hasOwn(progress, videoId);
    const previous = progress[videoId];
    if (next) progress[videoId] = next;
    else delete progress[videoId];
    try {
      userStateService.save({ strict: true });
    } catch (error) {
      // SQLite restores its state on failure. Undo only an attempted row
      // change still present in the guest's progress map.
      if (userState.progress === progress && (next ? progress[videoId] === next : !Object.hasOwn(progress, videoId))) {
        if (hadPrevious) progress[videoId] = previous;
        else delete progress[videoId];
      }
      if (error.statusCode) throw error;
      throw Object.assign(new Error(error.message, { cause: error }), { statusCode: 503 });
    }
    progressRevision += 1;
  }

  // Only overlapping HTTP bodies need a shared arrival order. The caller
  // supplies the authenticated account, never an identity from the payload.
  async function withVideoProgressWrite({ accountId, videoId, galleryId, checkpoint }, handle) {
    const key = JSON.stringify([accountId ?? null, videoId]);
    let batch = pendingProgressReads.get(key);
    if (!batch) {
      batch = { pending: new Map(), issued: 0, latest: null };
      pendingProgressReads.set(key, batch);
    }
    // Timer and teardown retries have separate sequences but represent one
    // frame. Share its arrival only while a copy is still reading the body.
    const arrival = ++batch.issued;
    const marker = typeof checkpoint === "string" && /^([a-f0-9]{32}):([1-9]\d{0,15})$/.exec(checkpoint);
    const token = marker ? checkpoint : arrival;
    let group = batch.pending.get(token);
    if (!group) {
      group = { index: arrival, pending: 0 };
      batch.pending.set(token, group);
    }
    group.pending++;
    try {
      return await handle(body => {
        const sameFrame = marker && marker[1] === body?.progressOrder?.sessionId
          && Number(marker[2]) <= body.progressOrder.sequence;
        const read = { batch, index: sameFrame ? group.index : arrival, galleryId };
        const progress = saveVideoProgress(videoId, body, read);
        return read.superseded ? { progress, progressSuperseded: true } : { progress };
      });
    } finally {
      if (--group.pending === 0) batch.pending.delete(token);
      if (!batch.pending.size) pendingProgressReads.delete(key);
    }
  }

  function saveVideoProgress(videoId, body = {}, read = null) {
    const userState = getUserState();
    const library = getLibrary();
    const position = Number(body.position || 0);
    const duration = Number(body.duration || body.total || 0);
    const bodyWorkId = String(body.workId || "");
    const workId = bodyWorkId && library.worksById.has(bodyWorkId) ? bodyWorkId : null;
    const order = normalizeVideoProgressOrder(body.progressOrder);
    const resetAtStart = body.resetAtStart === true;

    if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) {
      const error = new Error("播放进度无效");
      error.statusCode = 400;
      throw error;
    }
    if ((Object.hasOwn(body, "progressOrder") && !order)
      || (Object.hasOwn(body, "resetAtStart") && (!resetAtStart || !order || body.position !== 0 || position !== 0))) {
      throw Object.assign(new Error("播放进度标识无效"), { statusCode: 400 });
    }

    const existing = userState.progress[videoId];
    const previousOrder = normalizeVideoProgressOrder(existing?.progressOrder);
    // Within one producer the sequence takes precedence over HTTP arrival.
    if (order && previousOrder?.sessionId === order.sessionId && order.sequence <= previousOrder.sequence) {
      return getVideoProgress(videoId);
    }
    const normalizedPosition = Math.max(0, position);
    if (normalizedPosition === 0 && !resetAtStart) {
      if (Number(existing?.position || 0) > 0 || previousOrder) {
        return getVideoProgress(videoId, library.worksById.get(existing.workId || workId));
      }
      if (existing) persistVideoProgress(userState, videoId, null);
      return null;
    }

    // A newer request for this same work finished while the older body was
    // still arriving. Only a successful ordered commit can supersede it.
    // Gallery rows have no persisted work. Require the server-resolved media
    // and both original IDs to match before accepting that null identity.
    const identified = read?.galleryId == null ? Boolean(workId)
      : read.galleryId === videoId && body.workId === videoId && workId === null;
    const latest = read?.batch.latest;
    if (identified && latest && latest.index > read.index && order && previousOrder && order.sessionId !== previousOrder.sessionId
        && latest.sessionId === previousOrder.sessionId && latest.sequence === previousOrder.sequence
        && latest.workId === workId && existing.workId === workId && existing.duration === duration) {
      read.superseded = true;
      return getVideoProgress(videoId);
    }

    const progressOrder = order || previousOrder;
    persistVideoProgress(userState, videoId, {
      workId,
      position: normalizedPosition,
      duration,
      updatedAt: new Date().toISOString(),
      ...(progressOrder ? { progressOrder } : {})
    });
    if (read) {
      // A higher same-session sequence can itself have arrived first.
      const index = latest?.workId === workId ? Math.max(latest.index, read.index) : read.index;
      read.batch.latest = order && identified ? { ...order, workId, index } : null;
    }
    return getVideoProgress(videoId, library.worksById.get(workId));
  }

  function userStateSummary() {
    const library = getLibrary();
    const favorites = publicFavoriteSummary?.();
    const favoriteCount = favorites?.favoriteCount
      ?? Object.keys(getUserState().favorites).filter((workId) => library.worksById.has(workId)).length;
    const allHistory = cachedHistory();
    const latest = latestHistoryEntry(allHistory);
    const days = Number(recentWatchedDays || 0);
    const cutoff = days > 0 ? Date.now() - days * 24 * 60 * 60 * 1000 : 0;

    return {
      favoriteCount,
      historyCount: allHistory.entries.length,
      recentWatchedCount: countRecentHistory(allHistory, cutoff),
      recentWatchedDays,
      latestProgressAt: latest?.updatedAt || "",
      favoriteFolders: favorites?.favoriteFolders ?? publicFavoriteFolders()
    };
  }

  return {
    getVideoProgress,
    getWorkProgress,
    recentUnfinishedVideoProgress,
    historyEntries,
    historySnapshot,
    historyWorks,
    withVideoProgressWrite,
    saveVideoProgress,
    userStateSummary
  };
}
