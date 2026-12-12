import { comparePopularityMetadata, compareRatingCountMetadata } from "./work-sort-metadata.js";
import { progressUpdatedTime } from "../../../../../public/modules/fanhao/work-progress-time.js";

const compareText = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

// Both the query service and the legacy composition adapters use the same
// ordering. Per-sort derived values never survive their source snapshot.
export function createWorkSorter({
  metadataForWork,
  progressForWork,
  displayWorkTitle = (value) => String(value || "")
}) {
  return function sortWorks(works, sort, options = {}) {
    const list = [...works];
    const titles = new Map();
    function title(work) {
      const cached = titles.get(work);
      if (cached !== undefined || titles.has(work)) return cached;
      const value = displayWorkTitle(work.title || work.directoryName);
      titles.set(work, value);
      return value;
    }
    function compareTitles(a, b) {
      return compareText(title(a), title(b));
    }
    function compareUpdated(a, b) {
      const left = String(a.modifiedAt || ""), right = String(b.modifiedAt || "");
      return (left === right ? 0 : right.localeCompare(left)) || compareTitles(a, b);
    }
    // Keep each computed key alongside its work during comparison. Only
    // the sorted work references leave this call.
    function sortBy(keyFor, compare, tryGroupedSort) {
      const rows = list.map(work => ({ work, key: keyFor(work) }));
      if (!tryGroupedSort?.(rows, compare)) rows.sort(compare);
      for (let index = 0; index < rows.length; index++) list[index] = rows[index].work;
      return list;
    }

    if (sort === "title") return list.sort(compareTitles);
    if (sort === "videos") return list.sort((a, b) => Number(b.videoCount || 0) - Number(a.videoCount || 0) || compareTitles(a, b));
    if (sort === "progress") {
      return sortBy(work => progressUpdatedTime(progressForWork(work)), (a, b) => b.key - a.key || compareTitles(a.work, b.work));
    }

    const metadata = work => metadataForWork(work, options, sort);
    if (sort === "releaseDesc" || sort === "releaseAsc") {
      const asc = sort === "releaseAsc";
      return sortBy(work => String(metadata(work).releaseDate || ""), (a, b) => {
        if (a.key === b.key) return compareUpdated(a.work, b.work);
        if (!a.key || !b.key) return a.key ? -1 : 1;
        return asc ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key);
      }, sortRepeatedReleaseDates);
    }
    if (sort === "ratingAsc" || sort === "ratingDesc") {
      const asc = sort === "ratingAsc";
      return sortBy(metadata, (a, b) => {
        const am = a.key, bm = b.key;
        if ((am.rating === null) !== (bm.rating === null)) return am.rating === null ? 1 : -1;
        if (am.rating !== bm.rating) return asc ? am.rating - bm.rating : bm.rating - am.rating;
        return bm.ratingCount - am.ratingCount || compareUpdated(a.work, b.work);
      });
    }
    if (sort === "ratingCountDesc" || sort === "popularityDesc") {
      const compare = sort === "ratingCountDesc" ? compareRatingCountMetadata : comparePopularityMetadata;
      return sortBy(metadata, (a, b) => compare(a.key, b.key) || compareUpdated(a.work, b.work));
    }
    if (sort === "codeAsc" || sort === "codeDesc") {
      const direction = sort === "codeDesc" ? -1 : 1;
      return sortBy(work => metadata(work).code, (a, b) => direction * compareText(a.key, b.key) || compareUpdated(a.work, b.work));
    }
    const size = sort === "size" || sort === "sizeDesc" || sort === "sizeAsc";
    if (size || sort === "duration" || sort === "durationDesc" || sort === "durationAsc") {
      const keyFor = size
        ? work => (work.videos || []).reduce((sum, video) => sum + Number(video.size || 0), 0)
        : work => metadata(work).duration;
      const asc = sort === "sizeAsc" || sort === "durationAsc";
      return sortBy(keyFor, (a, b) => {
        if (a.key === b.key) return compareUpdated(a.work, b.work);
        return asc ? a.key - b.key : b.key - a.key;
      });
    }
    return list.sort(compareUpdated);
  };
}

// A library often contains many releases from a small set of dates. Sort
// those dates once, then apply the same stable tie-breaks within each day.
function sortRepeatedReleaseDates(rows, compare) {
  if (rows.length < 1024) return false;
  const dates = new Map();
  let interleaved = false;
  for (let index = 0; index < rows.length; index++) {
    // Native sort already handles ordered runs cheaply.
    if (index === 256 && !interleaved) return false;
    const row = rows[index];
    const group = dates.get(row.key);
    if (group) {
      if (row.key !== rows[index - 1].key) interleaved = true;
      group.push(row);
    } else {
      if (dates.size * 8 >= rows.length) return false;
      dates.set(row.key, [row]);
    }
  }
  const ordered = [...dates.values()].sort((a, b) => compare(a[0], b[0]));
  // Different strings can collate equally. Only an exact key match uses
  // modified time and title, so keep native traversal for such inputs.
  if (ordered.some((group, index) => index && !compare(ordered[index - 1][0], group[0]))) return false;
  let offset = 0;
  for (const group of ordered) {
    group.sort(compare);
    for (const row of group) rows[offset++] = row;
  }
  return true;
}
