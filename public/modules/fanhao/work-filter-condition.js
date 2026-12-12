const EXCLUSION_PREFIX = "not:";

// Search cards can have indexed metadata without a local sidecar file.
export function hasWorkSummaryOrFiles(work) {
  return Boolean(work.infoSummary) || Number(work.infoCount || 0) > 0;
}

export function excludedWorkFilter(filter) {
  return `${EXCLUSION_PREFIX}${filter}`;
}

export function baseWorkFilter(filter) {
  if (filter === "nonLtx") return "ltx";
  return filter.startsWith(EXCLUSION_PREFIX) ? filter.slice(EXCLUSION_PREFIX.length) : filter;
}
