export function createSearchRecoveryPanel(options) {
  return createReadRecoveryPanel(options);
}

export function showBrowseReadError(els, { error, subject, hintText, isCurrent, retry, retryClass }) {
  els.workGrid.replaceChildren(createReadRecoveryPanel({
    message: error?.message, heading: `${subject}暂时无法读取`, hintText, isCurrent, retry,
    retryLabel: "重新读取", className: "collection-error-state", retryClass,
    getFocusTarget: () => els.workGrid.querySelector("[data-read-recovery-retry]") || els.currentTitle
  }));
}

// A failed continuation stays mounted for an explicit retry. Restoring the
// previous label with a timer could overwrite the next attempt's busy state.
export function showWorkPageFailure(button, error) {
  if (!button?.isConnected) return;
  const cause = String(error?.message || "").trim() || "加载失败";
  button.title = cause;
  button.textContent = cause.includes("重试") ? cause : `${cause} · 重试加载`;
}

async function readWithFocus(button, read, isCurrent, getFocusTarget) {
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
      if (!target.matches("button, input, a, select, textarea")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
  } finally {
    events.abort();
  }
}

export function loadMoreWithKeyboardFocus(button, grid, loadNext, isCurrent) {
  if (document.activeElement !== button) return loadNext();
  // A sorted append may insert before the existing cards. Follow the first
  // new card in reading order, without moving focus for automatic scrolling.
  const existing = new Set(grid.querySelectorAll(".work-card"));
  return readWithFocus(button, loadNext, isCurrent, () => {
    if (button.isConnected) return button;
    const cards = grid.querySelectorAll(".work-card");
    for (const card of cards) {
      if (!existing.has(card)) return card.querySelector(".work-card-main");
    }
    return grid.querySelector(".load-more-row button") || cards[cards.length - 1]?.querySelector(".work-card-main");
  });
}

export function createReadRecoveryPanel({ message, isCurrent, retry, clear, getFocusTarget,
  heading = "搜索暂时失败", hintText = "重试将保留当前搜索条件。", retryLabel = "重试搜索",
  className = "search-error-state", retryClass = "search-retry-button" }) {
  const panel = document.createElement("div");
  panel.className = `empty-state read-error-state ${className}`;
  const copy = document.createElement("div");
  copy.className = "empty-state-copy";
  const title = document.createElement("strong");
  title.textContent = heading;
  const detail = document.createElement("span");
  detail.setAttribute("role", "alert");
  detail.textContent = message || "暂时无法读取结果，请重试。";
  const hint = document.createElement("span");
  hint.textContent = hintText;
  copy.append(title, detail, hint);
  const actions = document.createElement("div");
  actions.className = "empty-state-actions";
  const button = document.createElement("button");
  button.type = "button";
  button.className = `folder-button ${retryClass}`;
  button.setAttribute("data-read-recovery-retry", "");
  button.textContent = retryLabel;
  let busy = false;
  button.addEventListener("click", async () => {
    if (busy || !panel.isConnected || !isCurrent()) return;
    busy = true;
    try {
      await readWithFocus(button, () => {
        button.disabled = true;
        button.textContent = "正在重试…";
        return retry();
      }, isCurrent, getFocusTarget);
    } finally {
      busy = false;
      if (panel.isConnected && isCurrent()) { button.disabled = false; button.textContent = retryLabel; }
    }
  });
  actions.append(button);
  if (clear) {
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "text-button";
    clearButton.textContent = "清空搜索";
    clearButton.addEventListener("click", () => { if (panel.isConnected && isCurrent()) clear(); });
    actions.append(clearButton);
  }
  panel.append(copy, actions);
  return panel;
}
