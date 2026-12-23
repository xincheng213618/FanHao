import { prepareJasnaFilters } from "../../../../../public/modules/fanhao/jasna.js";
import { baseWorkFilter, hasWorkSummaryOrFiles } from "../../../../../public/modules/fanhao/work-filter-condition.js";
import { createWorkTraitSummary, deriveWorkTraits, isWorkTraitFilter, matchesWorkTraitFilter, prepareWorkTagFilters, summarizeWorkTraits } from "../../../../../lib/work-traits.js";

const fields = new Set([
  "favorite", "hasMagnet", "highRating", "info", "localMarkedA", "localOnly",
  "missingCover", "missingLocal", "playable", "progress", "rated", "vr"
]);

// All feeds apply the same conditions before sorting, counting and paging.
export function prepareWorkFilters(filters, matchField, getTraits, { stamp, collectFacets } = {}) {
  const conditions = filters.map(item => {
    const key = baseWorkFilter(item);
    const trait = isWorkTraitFilter(key);
    return { key, trait, excluded: item !== key, known: trait || fields.has(key) };
  });
  const hasTraits = conditions.some(condition => condition.trait);
  const matchTags = hasTraits && prepareWorkTagFilters(conditions.map(condition => condition.key));
  // Only positive parameters must match the same profile. An exclusion checks every profile.
  const matchJasna = hasTraits && prepareJasnaFilters(filters);
  const summary = hasTraits && collectFacets ? createWorkTraitSummary() : null;
  function matches(work) {
    let traits;
    for (const { key, trait, excluded, known } of conditions) {
      if (!known) continue;
      const hit = trait
        ? matchesWorkTraitFilter(traits ??= getTraits(work, stamp), key, matchTags, matchJasna) === true
        : Boolean(matchField(work, key, stamp));
      if (hit === excluded) return false;
    }
    summary?.add(work, traits);
    return true;
  }
  return {
    matches, summary,
    cacheable: conditions.every(condition => condition.known),
    personal: conditions.some(({ key }) => key === "favorite" || key === "progress")
  };
}

export function createWorkFilterService({
  primeWorkInfoFacets,
  favoriteStateService = { isFavoriteWork: () => false },
  isVrWork = () => false,
  playbackProgressService = { getWorkProgress: () => null },
  publicWorkAvailability = () => ({}),
  workHasCoreCover = () => false,
  workHasLocalMarker = () => false,
  workInfoFacetRow = () => null
} = {}) {
  function ratingFor(work) {
    return optionalNumber(workInfoFacetRow(work.id)?.rating, work.infoSummary?.rating);
  }

  function isMissingLocalCover(work) {
    return !work.missingLocal && !work.coverId && !work.infoSummary?.imageUrl && !workHasCoreCover(work.id);
  }

  function matchesField(work, filter) {
    switch (filter) {
      case "localOnly": return !work.missingLocal;
      case "missingLocal": return Boolean(work.missingLocal);
      case "playable": return Number(work.playableCount || 0) > 0;
      case "favorite": return favoriteStateService.isFavoriteWork(work.id);
      case "progress": return Boolean(playbackProgressService.getWorkProgress(work));
      case "info": return work.remotePrefixOnly || hasWorkSummaryOrFiles(work) || Boolean(workInfoFacetRow(work.id));
      case "rated": return ratingFor(work) !== null;
      case "highRating": return (ratingFor(work) ?? -Infinity) >= 4;
      case "vr": return isVrWork(work);
      case "localMarkedA": return workHasLocalMarker(work, "A");
      case "hasMagnet": return publicWorkAvailability(work).hasMagnet === true;
      case "missingCover": return isMissingLocalCover(work);
      case "all":
      default: return true;
    }
  }

  function matches(work, filter) {
    return prepareWorkFilters([filter], matchesField, traits).matches(work);
  }

  function filters(value) {
    const items = String(value || "all").split(",").map((item) => item.trim());
    return [...new Set(items.filter((item) => item && item !== "all"))];
  }

  function filter(works = [], value = "all", { onTraitFacets } = {}) {
    primeWorkInfoFacets?.(works);
    const requested = filters(value);
    if (!requested.length) return works;
    const { matches, summary } = prepareWorkFilters(requested, matchesField, traits, { collectFacets: Boolean(onTraitFacets) });
    const filtered = works.filter(matches);
    if (summary) onTraitFacets(summary.result());
    return filtered;
  }

  function facets(works = []) {
    primeWorkInfoFacets?.(works);
    const counts = {
      all: works.length, playable: 0, favorite: 0, progress: 0, info: 0,
      localOnly: 0, missingLocal: 0, rated: 0, highRating: 0, vr: 0,
      hasMagnet: 0, missingCover: 0
    };
    for (const work of works) {
      const missingLocal = Boolean(work.missingLocal);
      const infoRow = work.remotePrefixOnly ? null : workInfoFacetRow(work.id);
      const rating = optionalNumber(infoRow?.rating, work.infoSummary?.rating);
      if (Number(work.playableCount || 0) > 0) counts.playable += 1;
      if (favoriteStateService.isFavoriteWork(work.id)) counts.favorite += 1;
      if (playbackProgressService.getWorkProgress(work)) counts.progress += 1;
      if (work.remotePrefixOnly || infoRow || hasWorkSummaryOrFiles(work)) counts.info += 1;
      if (missingLocal) counts.missingLocal += 1;
      else counts.localOnly += 1;
      if (rating !== null) counts.rated += 1;
      if (rating !== null && rating >= 4) counts.highRating += 1;
      if (isVrWork(work)) counts.vr += 1;
      if (publicWorkAvailability(work).hasMagnet === true) counts.hasMagnet += 1;
      if (isMissingLocalCover(work)) counts.missingCover += 1;
    }
    return counts;
  }

  function traits(work) {
    return deriveWorkTraits(work, workInfoFacetRow(work.id) || {});
  }

  function traitFacets(works) {
    primeWorkInfoFacets?.(works);
    return summarizeWorkTraits(works, traits);
  }

  return { facets, filter, filters, matches, traits, traitFacets };
}

function optionalNumber(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}
