const DEFAULT_PENDING_KEYS = 32;
const DEFAULT_EXPLICIT_WRITES = 8;

// Records contain scalar identities and a small JSON body. Navigation and
// session creation belong to the page; already sent writes are never aborted.
export function createNovelProgressWriter({
  send,
  sendKeepalive,
  onResult,
  onError,
  onSettled,
  maxPendingKeys = DEFAULT_PENDING_KEYS,
  maxExplicit = DEFAULT_EXPLICIT_WRITES
}) {
  if (typeof send !== "function" || typeof sendKeepalive !== "function") {
    throw new TypeError("Novel progress transports are required");
  }
  for (const capacity of [maxPendingKeys, maxExplicit]) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("Invalid novel progress capacity");
  }
  const automatic = new Map();
  const resumeCandidates = new Map();
  const explicit = [];
  let active = null;
  let paused = false;

  function notify(callback, ...args) {
    // A view callback cannot prevent acknowledgement settlement or queue drain.
    try { callback?.(...args); } catch {}
  }

  function rejectCapacity(record) {
    const error = new Error("阅读进度保存队列暂忙，请稍后重试");
    error.code = "NOVEL_PROGRESS_QUEUE_FULL";
    notify(onError, record, error);
    notify(onSettled, record);
    return error;
  }

  function save(value, { explicit: needsReceipt = false } = {}) {
    const record = copyRecord(value, needsReceipt);
    const key = recordKey(record);
    if (needsReceipt) {
      if (explicit.length + Number(Boolean(active?.record.explicit)) >= maxExplicit) {
        return Promise.reject(rejectCapacity(record));
      }
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      explicit.push({ record, resolve, reject });
      paused = false;
      drain();
      return promise;
    }
    if (!automatic.has(key) && automatic.size >= maxPendingKeys) {
      rejectCapacity(record);
      return;
    }
    retireResumeCandidate(key, record);
    automatic.set(key, { record });
    paused = false;
    drain();
  }

  function drain() {
    if (paused || active) return;
    const next = explicit.shift() || automatic.values().next().value;
    if (!next) return;
    if (!next.record.explicit) automatic.delete(recordKey(next.record));
    active = next;
    void dispatch(next);
  }

  async function dispatch(entry) {
    try {
      const data = await send(entry.record);
      if (data?.progress) retireResumeCandidate(recordKey(entry.record), entry.record);
      notify(onResult, entry.record, data);
      entry.resolve?.(data);
    } catch (error) {
      if (!entry.record.explicit && !entry.supersededForResume) {
        const key = recordKey(entry.record);
        const candidate = newerRecord(resumeCandidates.get(key)?.record, automatic.get(key)?.record);
        if (!candidate || newerRecord(entry.record, candidate) !== candidate) retainFailure(key, entry, error);
      }
      notify(onError, entry.record, error);
      entry.reject?.(error);
    } finally {
      notify(onSettled, entry.record);
      active = null;
      drain();
    }
  }

  function retireResumeCandidate(key, record) {
    const candidate = resumeCandidates.get(key);
    if (candidate && newerRecord(candidate.record, record) === record) resumeCandidates.delete(key);
  }

  function supersedeActiveAutomatic(key, record) {
    const writing = active?.record;
    if (writing && !writing.explicit && recordKey(writing) === key && newerRecord(writing, record) === record) {
      active.supersededForResume = true;
    }
  }

  function flushKeepalive(value) {
    paused = true;
    const latest = new Map();
    if (active && !active.record.explicit && !active.supersededForResume) latest.set(recordKey(active.record), active.record);
    for (const [key, entry] of automatic) latest.set(key, newerRecord(latest.get(key), entry.record));
    if (value) {
      const current = copyRecord(value, false);
      const key = recordKey(current);
      latest.set(key, newerRecord(latest.get(key), current));
    }
    automatic.clear();
    for (const [key, record] of latest) {
      const request = { record };
      if (newerRecord(resumeCandidates.get(key)?.record, record) === record) {
        // The newer write owns the resume position while older requests settle.
        resumeCandidates.delete(key);
        resumeCandidates.set(key, request);
        if (active?.record !== record) supersedeActiveAutomatic(key, record);
      }
      // Start synchronously: pagehide cannot wait for the normal Promise queue.
      let receipt;
      try { receipt = sendKeepalive(record); }
      catch (error) {
        notify(onError, record, error);
        settleKeepalive(key, request, error);
        continue;
      }
      void Promise.resolve(receipt).then(
        data => {
          if (data?.progress) {
            // Repeated pagehide events can mirror one active write more than once.
            retireResumeCandidate(key, record);
            supersedeActiveAutomatic(key, record);
          }
          notify(onResult, record, data);
          settleKeepalive(key, request);
        },
        error => { notify(onError, record, error); settleKeepalive(key, request, error); }
      );
    }
  }

  function settleKeepalive(key, request, error) {
    if (resumeCandidates.get(key) === request && !retainFailure(key, request, error)) resumeCandidates.delete(key);
    notify(onSettled, request.record);
  }

  function retainFailure(key, request, error) {
    const status = error?.status ?? error?.statusCode;
    const canResume = error?.code === "NOVEL_PROGRESS_SESSION_EXPIRED" || status === undefined || status === 408 || status === 429 || status >= 500;
    if (!error || !canResume) return false;
    // Keep the measured position available for this document's next resume.
    request.failed = true;
    resumeCandidates.set(key, request);
    if (resumeCandidates.size > maxPendingKeys) {
      const failures = [...resumeCandidates].filter(([, entry]) => entry.failed);
      if (failures.length > maxPendingKeys) resumeCandidates.delete(failures[0][0]);
    }
    return true;
  }

  function resume() {
    paused = false;
    drain();
  }

  function pendingAutomatic(identity) {
    const key = recordKey(identity);
    const writing = active?.record;
    const current = writing && !writing.explicit && !active.supersededForResume && recordKey(writing) === key ? writing : null;
    return newerRecord(newerRecord(current, resumeCandidates.get(key)?.record), automatic.get(key)?.record) ?? null;
  }

  return { save, flushKeepalive, resume, pendingAutomatic };
}

function recordKey(record) {
  return JSON.stringify([
    record.bookId,
    record.sourceRealm ?? record.body?.sourceRealm ?? "",
    record.catalogRevision ?? record.body?.catalogRevision ?? ""
  ]);
}

function newerRecord(previous, current) {
  if (!previous || !current) return current ?? previous;
  if (previous.body.progressSessionId === current.body.progressSessionId
      && Number.isSafeInteger(previous.body.progressSequence) && Number.isSafeInteger(current.body.progressSequence)) {
    return previous.body.progressSequence > current.body.progressSequence ? previous : current;
  }
  return previous.revision > current.revision ? previous : current;
}

function copyRecord(value, explicit) {
  if (!value || typeof value !== "object" || !value.bookId || !value.body || typeof value.body !== "object") {
    throw new TypeError("Invalid novel progress record");
  }
  const body = copyScalars(value.body);
  const record = copyScalars(value, "body");
  return Object.freeze({ ...record, body: Object.freeze(body), explicit: Boolean(explicit) });
}

function copyScalars(value, omit) {
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === omit) continue;
    if (item !== null && !["string", "number", "boolean", "undefined"].includes(typeof item)) {
      throw new TypeError("Novel progress records must contain scalar values");
    }
    if (typeof item === "number" && !Number.isFinite(item)) throw new TypeError("Invalid novel progress number");
    result[key] = item;
  }
  return result;
}
