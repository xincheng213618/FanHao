// Only this helper appends to a page. A new query or a membership change
// (such as removing a favorite) replaces the array and drops its index.
const idsByPage = new WeakMap();

function existingIds(works) {
  const cached = idsByPage.get(works);
  if (cached?.size === works.length) return cached;
  return new Set(works.map(work => String(work.id)));
}

// Only an explicit empty list ends pagination. A missing list must leave the
// last successful page and its offset available for a retry.
export function requireWorkPage(data) {
  if (!Array.isArray(data?.works)) throw new Error("作品列表数据不完整，请重试。");
  return data;
}

export function applyWorkPage(state, data, { append = false, offset = 0, previousTotal = 0 } = {}) {
  const rows = requireWorkPage(data).works;
  const seen = append ? existingIds(state.works) : new Set();
  const added = [];
  for (const work of rows) {
    const id = String(work?.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    added.push(work);
  }
  // Pagination counts every consumed server row, including overlaps.
  const rawLoaded = offset + rows.length;
  const reportedTotal = data?.total == null ? NaN : Number(data.total);
  const total = Number.isSafeInteger(reportedTotal) && reportedTotal >= 0
    ? reportedTotal : Math.max(Number(previousTotal) || 0, rawLoaded);
  const hasMore = rows.length > 0 && rawLoaded < total;
  if (append) state.works.push(...added);
  else state.works = added;
  if (hasMore) idsByPage.set(state.works, seen);
  else idsByPage.delete(state.works);
  return { added, rawLoaded, total, hasMore };
}
