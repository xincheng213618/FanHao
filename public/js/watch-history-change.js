function storageKey(account) {
  return "fanhao.web.watchHistoryRevision.v1:" + JSON.stringify([account.owner, account.revision]);
}

export function publishWatchHistoryChange(account) {
  try { localStorage.setItem(storageKey(account), Date.now() + ":" + Math.random()); } catch {}
}

export function isWatchHistoryChange(event, account) {
  return event.storageArea === localStorage && Boolean(event.newValue) && event.key === storageKey(account);
}
