const EXCLUSION_PREFIX = "not:";

export function excludedWorkFilter(filter) {
  return `${EXCLUSION_PREFIX}${filter}`;
}

export function baseWorkFilter(filter) {
  if (filter === "nonLtx") return "ltx";
  return filter.startsWith(EXCLUSION_PREFIX) ? filter.slice(EXCLUSION_PREFIX.length) : filter;
}
