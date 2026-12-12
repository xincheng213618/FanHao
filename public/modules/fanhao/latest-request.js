const DEFAULT_READ_TIMEOUT_MS = 15_000;

// Only use this for cancellable reads. A transport may ignore abort, so
// release the caller independently and consume any late result or rejection.
export async function readWithTimeout(controller, load, { timeoutMs = DEFAULT_READ_TIMEOUT_MS, timeoutMessage = "读取超时，请重试" } = {}) {
  const { signal } = controller;
  const expire = () => controller.abort(new DOMException(timeoutMessage, "TimeoutError"));
  if (timeoutMs <= 0) expire();
  if (signal.aborted) throw signal.reason;
  let onAbort;
  const timer = setTimeout(expire, timeoutMs);
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(load()).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

export function createLatestRequestGate() {
  let controller = null;
  let sequence = 0;

  function begin() {
    controller?.abort();
    const requestController = new AbortController();
    const requestSequence = ++sequence;
    let deadline;
    controller = requestController;
    return {
      signal: requestController.signal,
      read(load, { timeoutMs = DEFAULT_READ_TIMEOUT_MS, timeoutMessage } = {}) {
        // Start on activation, not speculative preparation. A fallback or a
        // revision refresh on the same request shares the original deadline.
        const now = Date.now();
        deadline ??= now + timeoutMs;
        return readWithTimeout(requestController, load, { timeoutMs: deadline - now, timeoutMessage });
      },
      isCurrent: () => controller === requestController && sequence === requestSequence,
      finish: () => {
        if (controller === requestController) controller = null;
      }
    };
  }

  function cancel() {
    sequence += 1;
    controller?.abort();
    controller = null;
  }

  return { begin, cancel };
}
