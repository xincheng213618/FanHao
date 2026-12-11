const STORAGE_KEY = "fanhao.short-videos.collection-creation-receipts.v1";
const RECEIPT_KEY = /^[a-f0-9]{32}$/u;

export function sameCollectionAccount(account, current) {
  return Boolean(account?.owner && current?.owner === account.owner && current.revision === account.revision);
}

function readRecords() {
  try {
    const records = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(records) ? records.filter(record => typeof record?.key === "string" && RECEIPT_KEY.test(record.key)
      && typeof record.owner === "string" && record.owner.length > 0 && typeof record.revision === "string"
      && typeof record.videoId === "string" && record.videoId.length <= 200) : [];
  } catch { return []; }
}

function writeRecords(records) {
  try {
    if (records.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* The active picker can still retry its current request. */ }
}

export function collectionCreationReceipts(account) {
  return readRecords().filter(record => sameCollectionAccount(record, account)).reverse();
}

export function rememberCollectionCreation(account, key, videoId = "") {
  if (!account?.owner || !RECEIPT_KEY.test(key) || videoId.length > 200) return;
  const records = readRecords().filter(record => record.key !== key || !sameCollectionAccount(record, account));
  records.push({ key, owner: account.owner, revision: account.revision, videoId });
  writeRecords(records);
}

export function forgetCollectionCreation(account, key) {
  writeRecords(readRecords().filter(record => record.key !== key || !sameCollectionAccount(record, account)));
}
