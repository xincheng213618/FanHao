// One in-flight command. Pending state, retries and the operation ID survive
// shutdown in SQLite. Only the manager writes its profiles and receipts.
export function createFollowSync({ outbox, request }) {
  let controller = null;
  let timer = null;
  let active = null;
  let requested = false;

  function schedule(delay) {
    clearTimeout(timer);
    if (!controller || !Number.isFinite(delay)) return;
    timer = setTimeout(() => {
      const { signal } = controller;
      requested = false;
      // If the local database is busy even the acknowledgement may have to
      // wait. Replaying the same command is safe after a lost response.
      active = dispatch(signal).catch(() => 1000).then(nextDelay => {
        active = null;
        if (!signal.aborted) schedule(requested ? 0 : nextDelay);
      });
    }, delay);
    timer.unref?.();
  }

  function wake() {
    if (active) requested = true;
    else schedule(0);
  }

  async function dispatch(signal) {
    const item = outbox.next();
    if (!item) return Infinity;
    const { revision, operationId, secUid, managerId, retryAt } = item;
    if (retryAt > Date.now()) return Math.min(retryAt - Date.now(), 60000);
    if (managerId !== outbox.managerId) {
      outbox.settle(revision, "attention", "target_changed");
      return 0;
    }
    const active = Boolean(item.active);
    let receipt;
    let failure = "unavailable";
    try {
      receipt = await request("/api/profiles/follow", {
        method: "POST", body: { operationId, secUid, active, managerId },
        redirect: "error", timeoutMs: 3000, signal
      });
      failure = "invalid_receipt";
    } catch (error) {
      if (signal.aborted) return;
      if ([400, 409].includes(error?.statusCode)) {
        outbox.settle(revision, "attention", "rejected");
        return 0;
      }
      if ([404, 405].includes(error?.statusCode)) failure = "upgrade_required";
    }
    if (signal.aborted) return;
    if (receipt?.ok === true && receipt.operationId === operationId && receipt.secUid === secUid
        && receipt.active === active && ["synced", "unmatched"].includes(receipt.status)) {
      outbox.settle(revision, receipt.status);
      return 0;
    }
    const delay = Math.min(60000, 1000 * 2 ** Math.min(6, item.attempts));
    const updated = outbox.settle(revision, "pending", failure, Date.now() + delay);
    // Keep other authors moving without flooding a manager that's offline.
    return updated ? 1000 : 0;
  }

  function start() {
    if (!outbox.managerId || controller) return;
    controller = new AbortController();
    wake();
  }

  function stop() {
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    return active || Promise.resolve();
  }

  return { start, stop, wake };
}
