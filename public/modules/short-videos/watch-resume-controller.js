export function createShortVideoWatchResumeController({
  stage, player, video, resume = true, getActivePlayer, getVideo = () => video,
  getWatch = (current) => current?.watch, getContext = () => [], waitForFirstFrame, persist, onResume = () => {},
  onPresentationRelease = () => {},
  requestFrame = (callback) => window.requestAnimationFrame(callback), cancelFrame = (handle) => window.cancelAnimationFrame(handle), now = Date.now
}) {
  const videoId = String(video?.id || "");
  let currentVideo = video, pending = null, bootstrapFrame = 0, disposed = false, restored = false, initialWrite = false;
  let observedVideo = null, observedWatch = null;
  let recoveredSeekTarget = null;
  let autoSeek = null, seekOwner = null, lastValidPosition = null, reloadPosition = null, cancelledBeforePosition = false;
  let holdingPresentation = player.dataset.shortVideoWatchGated === "1";
  let presentationTimer = null, presentationFailed = false;
  const listeners = [];
  const latestVideo = () => {
    const latest = getVideo();
    if (String(latest?.id || "") === videoId && (latest !== observedVideo || latest.watch !== observedWatch)) {
      currentVideo = { ...currentVideo, ...latest,
        ...(latest.watch === undefined && currentVideo.watch !== undefined ? { watch: currentVideo.watch } : {}) };
      observedVideo = latest; observedWatch = latest.watch;
    }
    return currentVideo;
  };
  const isCurrent = () => !disposed && player.isConnected && stage.isConnected && player === getActivePlayer()
    && !player.classList.contains("is-ghost") && String(player.dataset.videoId || "") === videoId
    && String(getVideo()?.id || "") === videoId;
  const identity = () => [player.getAttribute?.("src") || player.currentSrc || "",
    String(player.dataset.shortVideoSourceGeneration || "0"), String(player.dataset.shortVideoSlot || ""),
    String(player.dataset.shortVideoPromotedAt || ""), String(player.dataset.shortVideoWarmScheduleToken || ""),
    String(player.dataset.shortVideoPlaybackIntentGeneration || "0"), ...getContext()];
  const owns = (owner) => isCurrent() && identity().every((value, index) => value === owner.identity[index]);
  const duration = () => { const value = Number(player.duration); return Number.isFinite(value) && value > 0 ? value : 0; };
  const canPersist = () => restored && !pending && isCurrent() && player.readyState >= 2
    && Number.isFinite(Number(player.currentTime))
    && (!cancelledBeforePosition || Number(player.currentTime) > 0)
    && (player.dataset.shortVideoFrameReady === "1" || typeof player.requestVideoFrameCallback !== "function");
  const write = (options = {}) => {
    if (!canPersist()) return false;
    lastValidPosition = Math.max(0, Number(player.currentTime));
    persist(latestVideo(), player, recoveredSeekTarget === null ? options : { ...options, recoveredSeekTarget });
    recoveredSeekTarget = null;
    initialWrite = false;
    return true;
  };
  const markRestored = (pendingSeekTarget = null) => {
    restored = true;
    initialWrite = true;
    recoveredSeekTarget = pendingSeekTarget;
    player.dataset.watchRestored = "1";
    player.dataset.watchRestoredAt = String(now());
  };
  const stopPending = () => {
    const previous = pending;
    pending = null;
    if (bootstrapFrame) cancelFrame(bootstrapFrame);
    bootstrapFrame = 0;
    if (previous?.frame) cancelFrame(previous.frame);
    previous?.abort.abort();
    previous?.stopPresentationWait?.();
    delete player.dataset.watchRestoreScheduled;
  };
  function releasePresentation(continuePlayback, targetReady = false) {
    if (!holdingPresentation) return;
    holdingPresentation = false;
    if (presentationTimer !== null) window.clearTimeout(presentationTimer);
    presentationTimer = null;
    delete player.dataset.shortVideoWatchGated;
    if (isCurrent()) onPresentationRelease(continuePlayback, targetReady);
  }
  function failPresentation() {
    if (!holdingPresentation) return;
    stopPending();
    autoSeek = null;
    // Keep the saved point even if the available stream cannot reach it.
    presentationFailed = true;
    releasePresentation(!player.error);
  }
  function cancel({ settle = true } = {}) {
    if (disposed) return;
    if (!settle && restored && isCurrent() && Number.isFinite(Number(player.currentTime))) {
      reloadPosition = Math.max(0, Number(player.currentTime));
    }
    else if (!settle && reloadPosition === null) reloadPosition = lastValidPosition;
    stopPending();
    autoSeek = null;
    if (!settle) seekOwner = null;
    // Explicit seek/play/pause settles the initial resume choice in favor of
    // the user's current position. Reload only invalidates the old async work.
    if (settle) {
      if (!restored) cancelledBeforePosition = true;
      reloadPosition = null; markRestored();
      releasePresentation(false);
    }
    else { restored = false; initialWrite = false; recoveredSeekTarget = null; presentationFailed = false; delete player.dataset.watchRestored; }
  }
  function commitSeek(seconds) {
    if (!isCurrent() || player.readyState < 1 || !duration()
      || !Number.isFinite(seconds) || seconds < 0 || seconds > duration()) return false;
    cancel();
    cancelledBeforePosition = false;
    lastValidPosition = seconds;
    initialWrite = false;
    persist(latestVideo(), player, { force: true, seekTarget: seconds });
    return true;
  }
  function resumePoint(watch, attempt) {
    if (!resume) return null;
    const progress = Number(watch?.progressMs || 0);
    const progressMs = Number.isFinite(progress) ? Math.max(0, progress) : 0;
    const target = progressMs / 1000;
    const remainingMs = duration() * 1000 - progressMs;
    // A pending seek is an explicit position awaiting confirmation. The usual
    // resume thresholds apply only to previously recorded playback progress.
    // A matching acknowledgement can remove the checkpoint during this restore.
    const pendingSeek = watch?.pendingSeek === true || (attempt?.pendingSeek === true && attempt.target === target);
    const eligible = pendingSeek ? remainingMs >= 0 : progressMs >= 1500 && remainingMs >= 1500;
    return eligible ? { target, pendingSeek } : null;
  }

  function beginRestore(target, restoringSource, pendingSeek) {
    const attempt = { identity: identity(), abort: new AbortController(), frame: 0, target, restoringSource, pendingSeek };
    pending = attempt;
    player.dataset.watchRestoreScheduled = "1";
    return attempt;
  }

  function scheduleRestore() {
    if (!isCurrent() || restored || pending || presentationFailed || !duration()) return;
    const watch = getWatch(latestVideo());
    if (reloadPosition === null && resume && (!watch || typeof watch !== "object")) return;
    const restoringSource = reloadPosition !== null;
    const point = restoringSource ? null : resumePoint(watch);
    const target = restoringSource ? Math.min(reloadPosition, Math.max(0, duration() - .2)) : (point?.target ?? null);
    if (target === null || (restoringSource && target <= 0)) {
      reloadPosition = null;
      markRestored();
      releasePresentation(true);
      write({ force: true });
      return;
    }
    const owner = beginRestore(target, restoringSource, point?.pendingSeek === true);
    if (holdingPresentation) {
      seekBeforePresentation(owner);
      return;
    }
    const afterFrame = (ready) => {
      if (pending !== owner) return;
      if (!owns(owner)) { stopPending(); return; }
      if (!ready || (typeof player.requestVideoFrameCallback === "function" && player.dataset.shortVideoFrameReady !== "1")) {
        stopPending();
        return;
      }
      owner.frame = requestFrame(() => {
        if (pending !== owner) return;
        owner.frame = 0;
        if (!owns(owner) || !duration()) { stopPending(); return; }
        if (!owner.restoringSource) {
          // Detail metadata or an accepted local write may arrive while the
          // first frame/RAF is pending. Commit the latest saved point only.
          const latestWatch = getWatch(latestVideo());
          if (!latestWatch || typeof latestWatch !== "object") { stopPending(); return; }
          const latestPoint = resumePoint(latestWatch, owner);
          if (!latestPoint) {
            pending = null;
            delete player.dataset.watchRestoreScheduled;
            markRestored();
            write({ force: true });
            return;
          }
          owner.target = latestPoint.target;
          owner.pendingSeek = latestPoint.pendingSeek;
        }
        pending = null;
        delete player.dataset.watchRestoreScheduled;
        try {
          autoSeek = { identity: owner.identity, target: owner.target };
          player.currentTime = owner.target;
          reloadPosition = null;
          cancelledBeforePosition = false;
          markRestored(owner.pendingSeek ? owner.target : null);
          if (!owner.restoringSource && owner.target > 0) onResume(owner.target);
          write({ force: true });
        } catch {
          autoSeek = null;
          // Keep the previous stored position if the media cannot seek yet.
          // A later metadata/play event can retry; there is no polling loop.
        }
      });
    };
    try { Promise.resolve(waitForFirstFrame(player, 1800, { signal: owner.abort.signal })).then(afterFrame, () => afterFrame(false)); }
    catch { afterFrame(false); }
  }

  function reconcilePresentationTarget(owner) {
    if (owner.restoringSource) return true;
    const watch = getWatch(latestVideo());
    if (!watch || typeof watch !== "object") {
      stopPending();
      autoSeek = null;
      return false;
    }
    const point = resumePoint(watch, owner);
    const target = point?.target ?? 0;
    const pendingSeek = point?.pendingSeek === true;
    if (target === owner.target) {
      owner.pendingSeek = pendingSeek;
      return true;
    }
    stopPending();
    autoSeek = null;
    seekBeforePresentation(beginRestore(target, false, pendingSeek));
    return false;
  }

  function seekBeforePresentation(owner) {
    const { target } = owner;
    const canObserveFrame = typeof player.requestVideoFrameCallback === "function";
    let frameHandle = null, frameGrace = null, presentedTime = null;
    const currentAttempt = () => pending === owner && owns(owner);
    const positioned = () => player.paused && !player.seeking && player.readyState >= 2
      && Math.abs(player.currentTime - target) < .05;
    const finish = () => {
      if (!currentAttempt() || !positioned() || !reconcilePresentationTarget(owner)) return;
      stopPending();
      reloadPosition = null;
      cancelledBeforePosition = false;
      markRestored(owner.pendingSeek ? owner.target : null);
      if (presentedTime !== null) player.shortVideoPresentedTime = presentedTime;
      if (player.dataset.shortVideoFrameReady !== "1") {
        player.dataset.shortVideoFrameReady = "1";
        player.dataset.shortVideoFrameReadyAt = String(now());
        player.dispatchEvent(new Event("shortvideoframeready"));
      }
      releasePresentation(true, true);
      if (!owner.restoringSource && target > 0) onResume(target);
      if (initialWrite) write({ force: true });
    };
    const sampleFrame = () => {
      frameHandle = player.requestVideoFrameCallback((_, metadata) => {
        frameHandle = null;
        if (!currentAttempt()) return;
        const time = metadata?.mediaTime;
        if (Number.isFinite(time) && Math.abs(time - target) < .15) {
          presentedTime = time;
          finish();
        } else sampleFrame();
      });
    };
    const decodedTarget = () => {
      if (!currentAttempt() || !positioned()) return;
      if (presentedTime !== null || !canObserveFrame) finish();
      else if (frameGrace === null) frameGrace = window.setTimeout(finish, 180);
    };
    owner.stopPresentationWait = () => {
      if (frameHandle !== null) player.cancelVideoFrameCallback?.(frameHandle);
      if (frameGrace !== null) window.clearTimeout(frameGrace);
      player.removeEventListener("seeked", decodedTarget);
      player.removeEventListener("canplay", decodedTarget);
    };
    if (!player.paused) player.pause();
    // A retained adjacent decoder may still be on the exact frame it left.
    if (player.dataset.shortVideoRetainedWatchFrame === "1" && player.dataset.shortVideoFrameReady === "1"
      && positioned()) {
      finish();
      return;
    }
    player.addEventListener("seeked", decodedTarget);
    player.addEventListener("canplay", decodedTarget);
    if (canObserveFrame) sampleFrame();
    try {
      autoSeek = { identity: owner.identity, target };
      player.currentTime = target;
    } catch {
      failPresentation();
    }
  }
  const listen = (event, listener) => { player.addEventListener(event, listener); listeners.push([event, listener]); };
  listen("loadedmetadata", scheduleRestore);
  listen("play", () => { if (holdingPresentation && isCurrent() && !player.paused) player.pause(); });
  listen("playing", () => { scheduleRestore(); write(initialWrite ? { force: true } : {}); });
  listen("shortvideoframeready", () => { scheduleRestore(); if (initialWrite) write({ force: true }); });
  listen("pause", () => write({ force: true }));
  listen("timeupdate", () => {
    scheduleRestore();
    if (!canPersist()) return;
    const length = duration(), current = Math.max(0, Number(player.currentTime || 0));
    if (length > 0 && length - current <= 0.8) {
      if (player.dataset.watchCompleted !== "1") { player.dataset.watchCompleted = "1"; write({ force: true, completed: true }); }
      return;
    }
    if (length > 0 && current < length * 0.5) player.dataset.watchCompleted = "";
    write(initialWrite ? { force: true } : {});
  });
  listen("ended", () => write({ force: true, completed: true }));
  listen("error", failPresentation);
  listen("seeking", () => {
    if (!isCurrent() || player.readyState < 1) return;
    if (autoSeek && owns(autoSeek) && Math.abs(Number(player.currentTime) - autoSeek.target) < .01) return;
    cancel();
    cancelledBeforePosition = false;
    seekOwner = { identity: identity() };
  });
  listen("seeked", () => {
    const owner = seekOwner || (initialWrite ? autoSeek : null);
    seekOwner = null;
    autoSeek = null;
    // Native seeks can settle after the first frame resumes.
    if (owner && owns(owner)) write({ force: true });
  });
  for (const event of ["emptied", "loadstart"]) listen(event, () => cancel({ settle: false }));
  if (holdingPresentation) presentationTimer = window.setTimeout(failPresentation, 3000);
  bootstrapFrame = requestFrame(() => { bootstrapFrame = 0; scheduleRestore(); });
  return Object.freeze({
    cancel, commitSeek, canPersist, flush: (options = { force: true }) => write(options),
    update(next) {
      if (disposed || String(next?.id || "") !== videoId) return false;
      currentVideo = { ...currentVideo, ...next, ...(next.watch === undefined && currentVideo.watch !== undefined ? { watch: currentVideo.watch } : {}) };
      if (holdingPresentation && pending && owns(pending)) reconcilePresentationTarget(pending);
      scheduleRestore();
      return true;
    },
    dispose() {
      if (disposed) return;
      stopPending();
      disposed = true;
      releasePresentation(false);
      autoSeek = null;
      seekOwner = null;
      listeners.forEach(([event, listener]) => player.removeEventListener(event, listener));
    }
  });
}
