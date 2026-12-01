import { captureCachedJsonFence, readCachedJson, writeCachedJson } from "../../../../js/cache.js?v=assets-7b1ec4efd8a5";
import { captureAccountOwner, isAccountOwnerCurrent } from "../../../../js/account-owner.js";

export async function updateCachedWorkDetail(work, baseUrl, accountScope = captureAccountOwner(baseUrl), { isCurrent = () => true, signal } = {}) {
  if (!work?.id || !isAccountOwnerCurrent(accountScope) || !isCurrent() || signal?.aborted) return null;
  const path = `/api/works/${encodeURIComponent(work.id)}`;
  const fence = captureCachedJsonFence(baseUrl, accountScope);
  const cached = await readCachedJson(baseUrl, path, { fence }).catch(() => null);
  if (!isCurrent()) return null;
  return writeCachedJson(baseUrl, path, { ...(cached?.payload || {}), work }, { fence, signal });
}
