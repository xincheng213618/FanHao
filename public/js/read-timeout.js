export const DEFAULT_READ_TIMEOUT_MS = 15_000;

// Only use this for cancellable reads. A transport may ignore abort, so
// release the caller independently and consume any late result or rejection.
export async function readWithTimeout(controller, load, {
  timeoutMs = DEFAULT_READ_TIMEOUT_MS, timeoutMessage = "读取超时，请重试", parentSignal
} = {}) {
  if (parentSignal?.aborted) throw parentSignal.reason;
  const combine = parentSignal && typeof globalThis.AbortSignal?.any === "function";
  const signal = combine ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  // Older WebViews need an explicit link. Keep it only for the lifetime of
  // this read because the same owner may remain active over many pages.
  const forwardAbort = parentSignal && !combine ? () => controller.abort(parentSignal.reason) : null;
  const expire = () => controller.abort(new DOMException(timeoutMessage, "TimeoutError"));
  if (timeoutMs <= 0) expire();
  if (signal.aborted) throw signal.reason;
  let onAbort;
  const timer = setTimeout(expire, timeoutMs);
  try {
    if (forwardAbort) parentSignal.addEventListener("abort", forwardAbort, { once: true });
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(load(signal)).then(resolve, reject);
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (forwardAbort) parentSignal.removeEventListener("abort", forwardAbort);
  }
}
