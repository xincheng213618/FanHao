import { DEFAULT_READ_TIMEOUT_MS, readWithTimeout } from "../../js/read-timeout.js";

export { readWithTimeout };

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
