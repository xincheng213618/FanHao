const TAP_MOVE_TOLERANCE = 8;

function isNearTouch(point, event) {
  return Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
    && Math.hypot(event.clientX - point.clientX, event.clientY - point.clientY) <= TAP_MOVE_TOLERANCE;
}

export function createShortVideoTapReveal({ getPanel, isInteractive, clickWindowMs = 520 }) {
  let contact = null;
  let wakeTap = null;

  function cancel() {
    contact = null;
    wakeTap = null;
  }

  function isWithinClickWindow(point, event) {
    const elapsed = event.timeStamp - point.timeStamp;
    return elapsed >= 0 && elapsed <= clickWindowMs;
  }

  function isPanelSurface(panel, target) {
    return panel?.isConnected && panel.contains(target) && !isInteractive(target);
  }

  function pointerDown(event, revealOnly) {
    const panel = getPanel();
    if (event.pointerType !== "touch" || event.isPrimary === false || event.button !== 0
      || !Number.isFinite(event.pointerId) || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)
      || !isPanelSurface(panel, event.target)) {
      cancel();
      return;
    }

    const pairedWake = wakeTap?.panel === panel && isNearTouch(wakeTap, event) && isWithinClickWindow(wakeTap, event)
      ? wakeTap : null;
    wakeTap = null;
    contact = revealOnly || pairedWake ? {
      panel, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY,
      revealOnly, pairedWake, release: null
    } : null;
  }

  function pointerMove(event) {
    if (!contact || contact.release || event.pointerId !== contact.pointerId) return;
    if (contact.panel !== getPanel() || !isNearTouch(contact, event)) cancel();
  }

  function pointerUp(event) {
    if (!contact || contact.release || event.pointerId !== contact.pointerId) return;
    if (contact.panel !== getPanel() || !isPanelSurface(contact.panel, event.target)
      || !isNearTouch(contact, event) || !Number.isFinite(event.timeStamp)) {
      cancel();
      return;
    }
    contact.release = { clientX: event.clientX, clientY: event.clientY, timeStamp: event.timeStamp };
  }

  function pointerCancel(event) {
    if (event.pointerType === "touch" || (contact && contact.pointerId === event.pointerId)) cancel();
  }

  function consumeClick(event) {
    if (!(event.detail >= 1)) return false;
    const candidate = contact;
    cancel();
    if (!candidate?.release || candidate.panel !== getPanel()
      || !isPanelSurface(candidate.panel, event.target) || !isNearTouch(candidate, event) || !isNearTouch(candidate.release, event)
      || !isWithinClickWindow(candidate.release, event)) return false;

    const matchesTouch = event.pointerType === "touch" && event.pointerId === candidate.pointerId;
    // Some engines expose the compatibility click as a MouseEvent without a pointer ID.
    const firesTouchEvents = event.sourceCapabilities?.firesTouchEvents;
    const matchesCompatibilityClick = (!event.pointerType && firesTouchEvents !== false)
      || (event.pointerType === "mouse" && firesTouchEvents === true);
    if (!matchesTouch && !matchesCompatibilityClick) return false;

    // Both clicks in a native double tap leave playback alone. The browser's
    // dblclick still reaches the player's usual like handler.
    if (!candidate.revealOnly) {
      return event.detail === 2 && isNearTouch(candidate.pairedWake, event) && isWithinClickWindow(candidate.pairedWake, event);
    }
    if (event.detail === 1) {
      wakeTap = {
        panel: candidate.panel, clientX: event.clientX, clientY: event.clientY, timeStamp: event.timeStamp
      };
    }
    return true;
  }

  return { pointerDown, pointerMove, pointerUp, pointerCancel, consumeClick, cancel };
}
