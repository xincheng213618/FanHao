// Own one ended request while its navigation and destination are prepared.
// Detail completion and explicit navigation updates flush the same request.
export function createShortVideoAutoNextController({ capture, owns, getNavigation, loadNavigation, prepareNext,
  advance, boundary, waiting = () => {}, failed = () => {}, onStateChange = () => {} }) {
  let pending = null, completed = null, submitting = false, disposed = false;
  const notify = () => onStateChange({
    waiting: pending?.phase === "waiting", error: completed?.phase === "failed",
    owner: pending?.owner || completed?.owner || null
  });
  const current = (entry) => !disposed && pending === entry && owns(entry.owner);
  const cancelPreparation = (entry) => {
    const preparation = entry?.preparation;
    if (!preparation) return;
    entry.preparation = null;
    preparation.controller.abort();
  };
  function cancel() {
    const changed = Boolean(pending || (!submitting && completed));
    cancelPreparation(pending);
    pending = null;
    // A synchronous navigation/boundary callback can itself cancel playback
    // work. Retain this completion during that call to deduplicate repeated
    // ended delivery; a later explicit user action clears it normally.
    if (!submitting) completed = null;
    if (changed) notify();
  }
  const fail = (entry, error) => {
    if (!current(entry)) { if (pending === entry) cancel(); return; }
    cancelPreparation(entry);
    pending = null;
    entry.phase = "failed";
    completed = entry;
    failed(error, entry.owner);
    notify();
  };
  function beginWaiting(entry) {
    if (entry.phase !== "waiting") {
      entry.phase = "waiting";
      waiting(entry.owner);
      if (!current(entry)) return false;
      notify();
    }
    return current(entry);
  }
  function submit(entry, nextId, video) {
    pending = null;
    completed = entry;
    entry.phase = "advanced";
    const isCurrent = () => completed === entry && owns(entry.owner);
    const reportFailure = (error) => {
      if (!isCurrent()) return;
      entry.phase = "failed";
      failed(error, entry.owner);
      notify();
    };
    notify();
    if (!isCurrent()) return;
    submitting = true;
    try {
      Promise.resolve(advance(entry.owner, nextId, { video, isCurrent })).catch(reportFailure);
    } catch (error) { reportFailure(error); }
    finally { submitting = false; }
  }
  function prepare(entry, nextId) {
    if (!beginWaiting(entry)) return;
    const preparation = { id: nextId, controller: new AbortController() };
    entry.preparation = preparation;
    const isCurrent = () => current(entry) && entry.preparation === preparation;
    const settle = (result) => {
      if (!isCurrent()) {
        if (pending === entry && entry.preparation === preparation) cancel();
        return;
      }
      entry.preparation = null;
      entry.prepared = { id: nextId, ...result };
      drive(entry);
    };
    let request;
    try { request = prepareNext(entry.owner, nextId, { signal: preparation.controller.signal, isCurrent }); }
    catch (error) { settle({ error }); return; }
    Promise.resolve(request).then(video => settle({ video }), error => settle({ error }));
  }
  function drive(entry, settled = false) {
    if (!current(entry)) { if (pending === entry) cancel(); return; }
    let navigation;
    try { navigation = getNavigation(entry.owner); } catch (error) { fail(entry, error); return; }
    const nextId = String(navigation?.nextId || "");
    if (entry.preparation?.id === nextId) return;
    cancelPreparation(entry);
    if (entry.prepared?.id !== nextId) entry.prepared = null;
    if (nextId) {
      if (nextId === String(entry.owner.id)) { fail(entry, new Error("相邻作品信息无效，请重试")); return; }
      if (entry.prepared && "error" in entry.prepared) fail(entry, entry.prepared.error);
      else if (entry.prepared) submit(entry, nextId, entry.prepared.video);
      else if (navigation.needsPreparation) prepare(entry, nextId);
      else submit(entry, nextId);
      return;
    }
    if (navigation?.known) {
      pending = null;
      completed = entry;
      entry.phase = "boundary";
      submitting = true;
      try { boundary(entry.owner); } finally { submitting = false; }
      notify();
      return;
    }
    if (navigation?.error || settled) { fail(entry, new Error("相邻作品读取失败，请再次切换重试")); return; }
    if (!beginWaiting(entry)) return;
    if (entry.loading) return;
    entry.loading = true;
    let request;
    try { request = loadNavigation(entry.owner); } catch (error) { fail(entry, error); return; }
    Promise.resolve(request).then(() => {
      if (!current(entry)) { if (pending === entry) cancel(); return; }
      entry.loading = false;
      drive(entry, true);
    }, (error) => {
      entry.loading = false;
      if (!entry.preparation) fail(entry, error);
    });
  }
  function ended(kind, target) {
    if (disposed) return false;
    const owner = capture(kind, target);
    if (!owner) return false;
    if ((pending && pending.owner.kind === kind && pending.owner.target === target && owns(pending.owner))
      || (completed && completed.owner.kind === kind && completed.owner.target === target && owns(completed.owner))) return true;
    cancel();
    pending = { owner, phase: "new", loading: false };
    drive(pending);
    return true;
  }
  function flush() {
    if (pending) drive(pending);
    else if (completed && !owns(completed.owner)) { completed = null; notify(); }
  }
  return Object.freeze({ ended, flush, cancel, isPending: () => Boolean(pending?.phase === "waiting"),
    dispose() { disposed = true; cancel(); } });
}
