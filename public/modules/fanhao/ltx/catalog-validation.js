import { hasIncompleteCatalogPagination } from "./catalog-pagination.js";

const DOWNLOAD_LINK = /^(?:ed2k:\/\/\|file\||magnet:\?)/i;
const ED2K_LINK = /^ed2k:\/\/\|file\|([^|]+)\|(\d+)\|[a-f0-9]{32}\|/i;
export const LTX_MAGNET_LINK = /^magnet:\?/i;

export function parseLtxEd2kLink(link) {
  const match = ED2K_LINK.exec(link);
  if (!match) return null;
  const size = Number(match[2]);
  return Number.isSafeInteger(size) && size > 0 ? { encodedName: match[1], size } : null;
}

export function isBrowsableLtxLink(link) {
  return LTX_MAGNET_LINK.test(link) || parseLtxEd2kLink(link) !== null;
}

export function isLtxCatalogItem(item) {
  return typeof item?.code === "string" && Boolean(item.code.trim()) && Array.isArray(item.links)
    && (item.pending_links == null || Array.isArray(item.pending_links))
    && item.links.every((link) => typeof link === "string" && !/[\r\n]/.test(link) && DOWNLOAD_LINK.test(link));
}

export function fullLtxCatalogRejection(response) {
  const items = (response?.data ?? response)?.items;
  if (!Array.isArray(items) || !items.every(isLtxCatalogItem)) return "format";
  if (hasIncompleteCatalogPagination(response)) return "pagination";

  const codes = new Set();
  let hasPublishedLinks = false;
  for (const item of items) {
    const code = item.code.trim().toUpperCase();
    if (codes.has(code)) return "duplicate";
    codes.add(code);
    if (!hasPublishedLinks) {
      const pending = new Set(item.pending_links);
      hasPublishedLinks = item.links.some((link) => !pending.has(link) && isBrowsableLtxLink(link));
    }
  }
  return hasPublishedLinks ? null : "format";
}
