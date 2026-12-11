export function hasIncompleteCatalogPage({ offset, hasMore, total }, itemCount) {
  return (offset != null && offset !== 0) || (hasMore != null && hasMore !== false)
    || (total != null && total !== itemCount);
}

export function hasIncompleteCatalogPagination(response) {
  const catalog = response?.data ?? response;
  if (!Array.isArray(catalog?.items)) return false;
  return [response, catalog].some((part) => hasIncompleteCatalogPage(part, catalog.items.length));
}
