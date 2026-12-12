export const DEFAULT_READ_TIMEOUT_MS = 15_000;

// Only use this for cancellable reads. A transport may ignore abort, so
// release the caller independently and consume any late result or rejection.
export async function readWithTimeout(controller, load, {
  timeoutMs = DEFAULT_READ_TIMEOUT_MS, timeoutMessage = "读取超时，请重试", parentSignal
} = {}) {
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  const expire = () => controller.abort(new DOMException(timeoutMessage, "TimeoutError"));
  if (timeoutMs <= 0) expire();
  if (signal.aborted) throw signal.reason;
  let onAbort;
  const timer = setTimeout(expire, timeoutMs);
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(load(signal)).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}
