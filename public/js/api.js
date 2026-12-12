import { captureWebAccount, checkWebAccountResponse } from "../platform/accounts/session-context.js";

export function createApiClient(options = {}) {
  const { isAndroidClient = false } = options;

  return async function api(path, requestOptions = {}) {
    const account = captureWebAccount();
    const init = { ...requestOptions };
    const returnResponse = init.returnResponse === true;
    delete init.returnResponse;
    // The server already sends no-store for JSON. Bypass the browser's cache
    // lock up front so a retry cannot queue behind a stalled read of this URL.
    if (init.signal && init.cache === undefined && String(init.method || "GET").toUpperCase() === "GET"
      && String(path).startsWith("/api/")) init.cache = "no-store";
    const headers = { ...(init.headers || {}) };
    if (account.owner && !/^\/api\/(?:auth|accounts)(?:\/|$)/.test(path)) headers["X-FanHao-Account-Owner"] = account.owner;
    if (isAndroidClient) headers["X-FanHao-Client"] = "android";
    if (init.body && typeof init.body !== "string") {
      init.body = JSON.stringify(init.body);
      headers["Content-Type"] = "application/json";
    }
    init.headers = headers;

    const response = await fetch(path, init);
    const payload = await response.json().catch(() => ({}));
    checkWebAccountResponse(response, account);
    if (!response.ok) {
      if (response.status === 401 && payload.loginUrl) {
        window.location.assign(payload.loginUrl);
      }
      const error = new Error(payload.error || `请求失败：${response.status}`);
      error.status = response.status;
      error.code = String(payload.code || "");
      error.retryable = response.status === 503 && payload.retryable === true;
      error.statusCode = response.status;
      error.payload = payload;
      error.job = payload.job || null;
      throw error;
    }
    return returnResponse ? { status: response.status, payload } : payload;
  };
}

export function addQueryParam(url, key, value) {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
}
