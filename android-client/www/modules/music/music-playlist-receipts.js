import { captureAccountOwner, isAccountOwnerCurrent, prepareAccountOwner } from "../../js/account-owner.js";

const STORAGE_PREFIX = "fanhao.android.music.playlist-creation.v1:";
const RECEIPT_KEY = /^\d{1,10}(?:-\d{1,10}){3}$/u;

function storageKey({ sourceUrl, account }) {
  const source = sourceUrl.replace(/\/+$/u, "");
  return `${STORAGE_PREFIX}${encodeURIComponent(source)}:${encodeURIComponent(account.owner)}`;
}

export function createMusicPlaylistReceipts({ getActiveUrl, request, newKey, refresh, publish, formatNumber }) {
  const creating = new Map();
  const unsaved = new Map();
  let confirmed = null, read = null, notice = null;

  function sameScope(scope, other) {
    return Boolean(scope && other && scope.sourceUrl === other.sourceUrl
      && scope.account.owner === other.account.owner && scope.account.revision === other.account.revision);
  }

  function currentScope() {
    if (!confirmed || confirmed.sourceUrl !== getActiveUrl() || !isAccountOwnerCurrent(confirmed.account)) return null;
    return confirmed;
  }

  function keysFor(scope) {
    const key = storageKey(scope);
    if (unsaved.has(key)) return [...unsaved.get(key)];
    try {
      const keys = JSON.parse(globalThis.localStorage?.getItem(key) || "[]");
      return Array.isArray(keys) ? [...new Set(keys.filter(value => typeof value === "string" && RECEIPT_KEY.test(value)))] : [];
    } catch { return []; }
  }

  function saveKeys(scope, keys) {
    const key = storageKey(scope);
    try {
      if (!globalThis.localStorage) throw new Error("Storage unavailable");
      if (keys.length) globalThis.localStorage.setItem(key, JSON.stringify(keys));
      else globalThis.localStorage.removeItem(key);
      unsaved.delete(key);
    } catch { unsaved.set(key, keys); }
  }

  function pendingKeys(scope) {
    return keysFor(scope).filter(key => !creating.get(key)?.());
  }

  function confirmAccount(account) {
    const sourceUrl = getActiveUrl();
    if (!sourceUrl || account?.owner === "pending" || account?.origin !== captureAccountOwner(sourceUrl).origin
      || !isAccountOwnerCurrent(account)) return;
    const scope = { sourceUrl, account };
    if (sameScope(confirmed, scope)) return;
    confirmed = scope;
    refresh();
  }

  function cancel({ forgetAccount = false, retainNotice = false } = {}) {
    const previous = read;
    read = null;
    previous?.controller.abort();
    if (!retainNotice) notice = null;
    if (forgetAccount) confirmed = null;
  }

  function recoveryState() {
    const scope = currentScope();
    return {
      count: scope ? pendingKeys(scope).length : 0,
      reading: sameScope(scope, read?.scope),
      text: sameScope(scope, notice?.scope) ? notice.text : ""
    };
  }

  async function create(sourceUrl, body, isCurrent) {
    const account = await prepareAccountOwner(sourceUrl);
    if (!isCurrent() || account.owner === "pending" || !isAccountOwnerCurrent(account) || sourceUrl !== getActiveUrl()) return null;
    const scope = { sourceUrl, account };
    const key = body.idempotencyKey || newKey();
    const alreadyPending = keysFor(scope).includes(key);
    cancel();
    creating.set(key, isCurrent);
    if (!alreadyPending) saveKeys(scope, [...keysFor(scope), key]);
    confirmAccount(account);
    refresh();
    try {
      const data = await request(sourceUrl, "/api/music/playlists", {
        method: "POST", body: { ...body, idempotencyKey: key }, timeoutMs: 0, accountScope: account
      });
      if (typeof data?.playlist?.id !== "string" || !data.playlist.id) throw new TypeError("未收到完整的歌单创建回执");
      return {
        playlist: data.playlist,
        acknowledge() {
          if (!isCurrent() || !isAccountOwnerCurrent(account)) return;
          saveKeys(scope, keysFor(scope).filter(value => value !== key));
          refresh();
        }
      };
    } catch (error) {
      const status = error?.statusCode ?? error?.status;
      if (!alreadyPending && (status === 400 || status === 409) && error?.code !== "ACCOUNT_CHANGED") {
        saveKeys(scope, keysFor(scope).filter(value => value !== key));
      }
      if (error instanceof TypeError) throw new Error("歌单创建回执尚未确认，可核对原结果。", { cause: error });
      throw error;
    } finally {
      creating.delete(key);
      if (isCurrent()) refresh();
    }
  }

  async function recover(ownsView) {
    const scope = currentScope();
    if (!scope || read || !ownsView()) return;
    const keys = pendingKeys(scope);
    if (!keys.length) return;
    const operation = { scope, controller: new AbortController() };
    const ownsRead = () => read === operation && sameScope(scope, currentScope()) && ownsView();
    read = operation;
    notice = null;
    refresh();
    const playlists = new Map();
    const verified = new Set();
    let removed = 0;
    try {
      for (const key of keys) {
        let data;
        try {
          data = await request(scope.sourceUrl, `/api/music/playlists/creation-receipts/${encodeURIComponent(key)}`, {
            cache: "no-store", signal: operation.controller.signal, timeoutMs: 12000, accountScope: scope.account
          });
        } catch (error) {
          if (!ownsRead()) return;
          if ((error?.statusCode ?? error?.status) === 410) { verified.add(key); removed += 1; }
          continue;
        }
        if (!ownsRead()) return;
        const playlist = data?.playlist;
        if (typeof playlist?.id !== "string" || !playlist.id || typeof playlist.name !== "string" || !playlist.name.trim()) continue;
        verified.add(key);
        playlists.set(playlist.id, playlist);
      }
      if (!ownsRead()) return;
      saveKeys(scope, keysFor(scope).filter(key => !verified.has(key)));
      const count = pendingKeys(scope).length;
      const restored = playlists.size ? publish([...playlists.values()]) : [];
      const found = restored.length === 1 ? `已查回「${restored[0].name}」。`
        : restored.length ? `已查回 ${formatNumber(restored.length)} 份歌单。` : "";
      const gone = removed ? `有 ${formatNumber(removed)} 份原歌单已删除。` : "";
      const waiting = count ? `还有 ${formatNumber(count)} 份歌单回执待核对，可稍后重试。` : "";
      notice = { scope, text: found + gone + waiting };
    } finally {
      if (read === operation) {
        read = null;
        if (ownsView()) refresh();
      }
    }
  }

  return { cancel, confirmAccount, create, recover, recoveryState };
}
