import { progressUpdatedTime } from "../../work-progress-time.js";

const workTitleCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function selectVisibleWorks(works, options = {}) {
  const query = String(options.query || "").trim().toLowerCase();
  const filters = Array.isArray(options.filters) ? options.filters : [];
  const includesText = options.includesText || defaultIncludesText;
  const workSearchText = options.workSearchText || defaultWorkSearchText;
  const hideCompilation = !options.showCompilationWorks && options.isCompilation;
  const hideMissing = !options.showMissingLocalWorks && !filters.includes("missingLocal") && !filters.includes("not:localOnly");
  const matchesFilter = options.matchesFilter;
  const compareTitle = options.compareTitle || compareWorkTitle;

  function selected(work) {
    if (hideMissing && work?.missingLocal) return false;
    if (hideCompilation && hideCompilation(work)) return false;
    if (matchesFilter) {
      for (const filter of filters) if (!matchesFilter(work, filter)) return false;
    }
    return !query || includesText(work?.title, query)
      || includesText(work?.directoryName, query)
      || includesText(work?.relativePath, query)
      || includesText(workSearchText(work), query);
  }

  // Build only the array we sort. Compute derived keys once per visible
  // card, then return the same card objects, in their new order.
  const source = works || [];
  function sortPrepared(project, compare) {
    const rows = [];
    source.forEach(work => {
      if (selected(work)) rows.push(work === undefined ? undefined : project(work));
    });
    rows.sort(compare);
    for (let index = 0; index < rows.length; index++) rows[index] = rows[index]?.work;
    return rows;
  }

  const sortMode = options.sortMode || "title";
  const compareTies = (a, b) => compareModified(a, b) || compareTitle(a, b);
  if (sortMode === "progress") {
    return sortPrepared(work => ({ work, time: progressUpdatedTime(work?.progress) }), (a, b) => b.time - a.time);
  }
  if (sortMode === "releaseDesc" || sortMode === "releaseAsc") {
    const direction = sortMode === "releaseAsc" ? "asc" : "desc";
    return sortPrepared(releaseKey, (a, b) => compareReleaseKeys(a, b, direction) || compareTitle(a.work, b.work));
  }
  if (sortMode === "ratingDesc" || sortMode === "ratingAsc" || sortMode === "ratingCountDesc" || sortMode === "popularityDesc") {
    return sortPrepared(ratingKey, (a, b) => compareRatingKeys(a, b, sortMode) || compareTitle(a.work, b.work));
  }
  const visible = source.filter(selected);
  if (sortMode === "ranking") return visible.sort((a, b) => compareWorkRanking(a, b) || compareTitle(a, b));
  if (sortMode === "updated") return visible.sort(compareModified);
  if (sortMode === "sizeAsc" || sortMode === "sizeDesc") {
    const direction = sortMode === "sizeAsc" ? 1 : -1;
    return visible.sort((a, b) => direction * (Number(a?.videoSize || 0) - Number(b?.videoSize || 0)) || compareTies(a, b));
  }
  if (sortMode === "durationAsc" || sortMode === "durationDesc") {
    const direction = sortMode === "durationAsc" ? 1 : -1;
    return visible.sort((a, b) => direction * (Number(a?.infoSummary?.durationMinutes || 0) - Number(b?.infoSummary?.durationMinutes || 0)) || compareTies(a, b));
  }
  if (sortMode === "codeAsc" || sortMode === "codeDesc") {
    const direction = sortMode === "codeAsc" ? 1 : -1;
    return visible.sort((a, b) => direction * workTitleCollator.compare(workCode(a), workCode(b)) || compareTies(a, b));
  }
  if (sortMode === "videos") return visible.sort((a, b) => Number(b?.videoCount || 0) - Number(a?.videoCount || 0) || compareTitle(a, b));
  return visible.sort(compareTitle);
}

function compareModified(a, b) {
  const left = String(a?.modifiedAt || ""), right = String(b?.modifiedAt || "");
  return left === right ? 0 : right.localeCompare(left);
}

function workCode(work) {
  return work?.infoSummary?.code || work?.title || work?.directoryName || "";
}

export function compareWorkRanking(a, b) {
  const aRank = Number(a?.ranking?.rankNo || 0);
  const bRank = Number(b?.ranking?.rankNo || 0);
  const aHas = Number.isFinite(aRank) && aRank > 0;
  const bHas = Number.isFinite(bRank) && bRank > 0;
  if (aHas !== bHas) return aHas ? -1 : 1;
  if (aHas && aRank !== bRank) return aRank - bRank;
  return 0;
}

function ratingKey(work) {
  const summary = work?.infoSummary;
  return { work, rating: numericRating(summary?.rating), count: Number(summary?.ratingCount || 0) };
}

function compareRatingKeys(a, b, mode) {
  if (mode === "popularityDesc" || mode === "ratingCountDesc") {
    const leftCount = positiveCount(a.count), rightCount = positiveCount(b.count);
    if (mode === "popularityDesc") {
      const delta = (b.rating ?? 0) * rightCount - (a.rating ?? 0) * leftCount;
      if (delta) return delta;
    }
    if (leftCount !== rightCount) return rightCount - leftCount;
  }
  if ((a.rating === null) !== (b.rating === null)) return a.rating === null ? 1 : -1;
  if (a.rating !== b.rating) return mode === "ratingAsc" ? a.rating - b.rating : b.rating - a.rating;
  if (a.count !== b.count) return b.count - a.count;
  return compareModified(a.work, b.work);
}

export function compareWorkRating(a, b, direction = "desc") {
  return compareRatingKeys(ratingKey(a), ratingKey(b), direction === "asc" ? "ratingAsc" : "ratingDesc");
}

export function compareWorkRatingCount(a, b) {
  return compareRatingKeys(ratingKey(a), ratingKey(b), "ratingCountDesc");
}

export function compareWorkPopularity(a, b) {
  return compareRatingKeys(ratingKey(a), ratingKey(b), "popularityDesc");
}

function positiveCount(count) {
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export function workPopularity(work) {
  const { rating, count } = ratingKey(work);
  return rating === null ? 0 : rating * positiveCount(count);
}

function releaseKey(work) {
  return { work, date: String(work?.infoSummary?.releaseDate || "").trim() };
}

function compareReleaseKeys(a, b, direction) {
  if (a.date === b.date) return compareModified(a.work, b.work);
  if (!a.date || !b.date) return a.date ? -1 : 1;
  return direction === "asc" ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
}

export function compareWorkReleaseDate(a, b, direction = "desc") {
  return compareReleaseKeys(releaseKey(a), releaseKey(b), direction);
}

export function numericRating(value) {
  if (value === null || value === undefined || value === "") return null;
  const rating = Number(value);
  return Number.isFinite(rating) ? rating : null;
}

export function compareWorkTitle(a, b) {
  return workTitleCollator.compare(String(a?.title || a?.directoryName || ""), String(b?.title || b?.directoryName || ""));
}

function defaultIncludesText(value, query) {
  return String(value || "").toLowerCase().includes(query);
}

function defaultWorkSearchText(work) {
  return [work?.infoSummary?.title, work?.infoSummary?.code, work?.personName, work?.person?.name].filter(Boolean).join(" ");
}
