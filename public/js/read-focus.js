// Hand off focus only if the initiating control still owns the interaction.
export async function readWithFocus(button, read, isCurrent, getFocusTarget) {
  const hadFocus = document.activeElement === button;
  let newerFocusIntent = false;
  const events = new AbortController();
  const noteIntent = event => {
    if (event.type !== "focusin" || event.target !== document.body) newerFocusIntent = true;
  };
  for (const type of ["pointerdown", "keydown", "wheel", "touchmove", "focusin"]) {
    document.addEventListener(type, noteIntent, { capture: true, passive: true, signal: events.signal });
  }
  try {
    await read();
    if (!hadFocus || newerFocusIntent || !isCurrent()) return;
    const target = getFocusTarget();
    if (target?.isConnected) {
      if (!target.matches("button, input, a, select, textarea, [tabindex]")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
  } finally {
    events.abort();
  }
}
