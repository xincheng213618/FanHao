// Only use this for cancellable reads. A transport may ignore abort, so
// release the caller independently and consume any late result or rejection.
export async function readWithTimeout(controller, load, { timeoutMs = 15_000, timeoutMessage = "读取超时，请重试" } = {}) {
  const { signal } = controller;
  if (signal.aborted) throw signal.reason;
  let onAbort;
  const timer = setTimeout(() => controller.abort(new DOMException(timeoutMessage, "TimeoutError")), timeoutMs);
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
    controller = requestController;
    return {
      signal: requestController.signal,
      read: (load, options) => readWithTimeout(requestController, load, options),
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
