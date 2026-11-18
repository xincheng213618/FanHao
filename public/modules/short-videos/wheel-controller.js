function normalizeWheelInput(event, { lineHeight = 16, pageHeight = 720, pageWidth = pageHeight } = {}) {
  if (!event || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
  const x = Number(event.deltaX ?? 0), y = Number(event.deltaY);
  if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) === Math.abs(y)) return null;
  const horizontal = Math.abs(x) > Math.abs(y);
  const mode = Number(event.deltaMode ?? 0);
  const scale = mode === 1 ? lineHeight : mode === 2 ? (horizontal ? pageWidth : pageHeight) : mode === 0 ? 1 : 0;
  const amount = (horizontal ? x : y) * scale;
  // A detent can be reported in pixels, lines, or pages. The off-axis ratio
  // stays comparable across modes without guessing which device generated it.
  return Number.isFinite(amount) ? { horizontal, amount, nearVertical: Math.abs(x) <= Math.abs(y) * .12 } : null;
}

export function normalizeShortVideoWheelDelta(event, options) {
  const input = normalizeWheelInput(event, options);
  return input && !input.horizontal ? input.amount : 0;
}

export function createShortVideoWheelController({
  captureOwner, ownsOwner, clearOwner, onDrag, onSnap, onCancelDrag, onFlushDrag,
  onNavigate, queueDirection, isLocked, getIgnoreUntil, getScope, hasPointerSession = () => false,
  canStepGallery = () => false, onStepGallery = () => {},
  now = Date.now, setTimer = (callback, delay) => window.setTimeout(callback, delay),
  clearTimer = (handle) => window.clearTimeout(handle), pageHeight = () => 720, pageWidth = () => 1280,
  distance = 82, idleMs = 220, newGestureGapMs = 160, onError = () => {}
}) {
  let delta = 0, lastAt = null, lastStep = null, consumed = false, visualOwner = null;
  let galleryGesture = null;
  let timer = null, timerToken = 0, lifecycle = 0, scope = null, disposed = false;
  const clearPending = () => { timerToken += 1; if (timer != null) clearTimer(timer); timer = null; };
  const schedule = (callback, delay) => {
    clearPending();
    const token = timerToken;
    timer = setTimer(() => { if (token !== timerToken || disposed) return; timer = null; callback(); }, delay);
  };
  const clearVisual = () => {
    const owner = visualOwner;
    visualOwner = null; delta = 0;
    if (owner) { onCancelDrag(owner); clearOwner(owner); }
  };
  const settleVisual = (owner) => {
    if (owner && ownsOwner(owner) && !hasPointerSession()) onSnap(owner);
    else if (owner) clearOwner(owner);
  };
  const cancelVisual = () => { clearPending(); clearVisual(); };
  const cancel = ({ preserveConsumed = false } = {}) => {
    cancelVisual();
    if (!preserveConsumed) {
      lifecycle += 1;
      consumed = false; lastStep = null; lastAt = null; scope = null; galleryGesture = null;
    }
  };
  const release = () => {
    clearPending();
    if (disposed || !consumed) return;
    const owner = visualOwner;
    const finish = () => {
      if (isLocked()) return; // The navigation completion calls release again.
      const remaining = idleMs - (now() - (lastAt ?? now()));
      if (remaining > 0) { schedule(finish, Math.max(16, remaining)); return; }
      consumed = false; lastStep = null; delta = 0;
      if (visualOwner === owner) visualOwner = null;
      settleVisual(owner);
    };
    const remaining = idleMs - (now() - (lastAt ?? now()));
    if (!isLocked() && remaining <= 0) finish();
    else schedule(finish, Math.max(16, remaining));
  };
  const routeGalleryWheel = (input, owner, event, timestamp) => {
    if (galleryGesture && timestamp - galleryGesture.lastAt >= idleMs) galleryGesture = null;
    const eligible = canStepGallery(owner, event);
    if (!eligible && !galleryGesture?.horizontal) return false;
    if (!galleryGesture) {
      // A vertical gesture can first encounter the gallery after the reel
      // switch. Its off-axis tail still belongs to the original swipe.
      const verticalTail = consumed && lastAt !== null && timestamp - lastAt < idleMs;
      const horizontal = input.horizontal && !verticalTail;
      galleryGesture = { horizontal, owner, lastAt: timestamp, delta: 0, consumed: false };
      if (horizontal) cancelVisual();
    }
    const gesture = galleryGesture;
    gesture.lastAt = timestamp;
    if (!gesture.horizontal) {
      if (!input.horizontal) return false;
      lastAt = timestamp;
      if (consumed) release();
      return true;
    }
    // Keep the originating axis until the trackpad is quiet, including momentum
    // whose dominant direction changes or arrives after the work has changed.
    if (!input.horizontal || gesture.consumed) return true;
    if (!eligible || !ownsOwner(gesture.owner) || isLocked() || timestamp < getIgnoreUntil()) {
      gesture.consumed = true;
      return true;
    }
    if (Math.sign(gesture.delta) !== Math.sign(input.amount)) gesture.delta = 0;
    gesture.delta += input.amount;
    if (Math.abs(gesture.delta) >= distance) {
      gesture.consumed = true;
      try {
        onStepGallery(gesture.delta > 0 ? 1 : -1, gesture.owner);
      } catch (error) {
        onError(error);
      }
    }
    return true;
  };
  const handle = (event) => {
    if (disposed) return false;
    const input = normalizeWheelInput(event, { pageHeight: Number(pageHeight()) || 720, pageWidth: Number(pageWidth()) || 1280 });
    if (!input || Math.abs(input.amount) < 2) return false;
    if (hasPointerSession()) { cancelVisual(); return false; }
    const owner = captureOwner();
    if (!owner || !ownsOwner(owner)) { cancel(); return false; }
    const currentScope = getScope();
    if (scope !== currentScope) cancel();
    scope = currentScope;
    const timestamp = now();
    if (routeGalleryWheel(input, owner, event, timestamp)) return true;
    if (input.horizontal) {
      // Keep observing the tail over an ordinary video without intercepting
      // its native wheel event. The same gesture may arrive at a gallery next.
      if (consumed && lastAt !== null && timestamp - lastAt < idleMs) {
        lastAt = timestamp;
        release();
      }
      return false;
    }
    const { amount } = input;
    if (visualOwner && !ownsOwner(visualOwner)) clearVisual();
    const gap = lastAt == null ? Infinity : timestamp - lastAt;
    const locked = isLocked();
    if (consumed && gap >= idleMs && !locked) { consumed = false; lastStep = null; }
    lastAt = timestamp;
    const magnitude = Math.abs(amount);
    const direction = Math.sign(amount);
    const fullVerticalStep = input.nearVertical && magnitude >= distance;
    const reversing = lastStep && direction !== lastStep.direction;
    // Calm, strong vertical steps can arrive before the animation completes.
    // A repeat also needs to match the previous full step's strength, so a
    // decaying same-direction tail can't masquerade as a second detent.
    const quickStep = consumed && lastStep && fullVerticalStep
      && (reversing ? gap >= newGestureGapMs / 2
        : gap >= newGestureGapMs * .75 && lastStep.magnitude >= distance && magnitude >= lastStep.magnitude);
    const canAdvance = quickStep || (timestamp >= getIgnoreUntil() && gap >= newGestureGapMs && magnitude >= 70);
    if (locked && canAdvance) {
      queueDirection(direction, owner);
      consumed = true;
      lastStep = { direction, magnitude: fullVerticalStep ? magnitude : 0 };
      clearVisual(); release(); return true;
    }
    if (consumed && !locked && canAdvance) {
      consumed = false; delta = 0;
    }
    if (locked || consumed || (timestamp < getIgnoreUntil() && !quickStep)) {
      consumed = true; clearVisual(); release(); return true;
    }
    if (gap > 260 || Math.sign(delta) !== Math.sign(amount)) delta = 0;
    visualOwner = owner;
    delta = Math.max(-180, Math.min(180, delta + amount));
    const visual = delta * -0.55;
    onDrag(owner, visual);
    schedule(() => {
      if (visualOwner !== owner) return;
      visualOwner = null; delta = 0;
      settleVisual(owner);
    }, 160);
    if (Math.abs(delta) < distance) return true;
    const motion = { dragDistance: Math.abs(visual), velocity: Math.min(1.4, Math.abs(amount) / 80) };
    delta = 0; consumed = true;
    lastStep = { direction, magnitude: fullVerticalStep ? magnitude : 0 };
    onFlushDrag(owner);
    release();
    const navigationLifecycle = lifecycle;
    try {
      Promise.resolve(onNavigate(direction, motion, owner)).catch((error) => {
        if (!disposed && lifecycle === navigationLifecycle) onError(error);
      }).finally(() => { if (!disposed && lifecycle === navigationLifecycle) release(); });
    } catch (error) {
      if (!disposed && lifecycle === navigationLifecycle) { release(); onError(error); }
    }
    return true;
  };
  return { handle, release, cancelVisual, cancel, dispose() { if (!disposed) { cancel(); disposed = true; clearPending(); } } };
}
