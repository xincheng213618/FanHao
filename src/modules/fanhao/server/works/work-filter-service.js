import { prepareJasnaFilters } from "../../../../../public/modules/fanhao/jasna.js";
import { createWorkTraitSummary, deriveWorkTraits, isWorkTraitFilter, matchesWorkTraitFilter, prepareWorkTagFilters, summarizeWorkTraits } from "../../../../../lib/work-traits.js";

export function createWorkFilterService({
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

  function matches(work, filter) {
    if (isWorkTraitFilter(filter)) return matchesWorkTraitFilter(traits(work), filter) === true;
    switch (filter) {
      case "localOnly": return !work.missingLocal;
      case "missingLocal": return Boolean(work.missingLocal);
      case "playable": return Number(work.playableCount || 0) > 0;
      case "favorite": return favoriteStateService.isFavoriteWork(work.id);
      case "progress": return Boolean(playbackProgressService.getWorkProgress(work));
      case "info": return work.remotePrefixOnly || Boolean(workInfoFacetRow(work.id)) || Number(work.infoCount || 0) > 0;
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

  function filters(value) {
    const items = String(value || "all").split(",").map((item) => item.trim());
    return [...new Set(items.filter((item) => item && item !== "all"))];
  }

  function filter(works = [], value = "all", { onTraitFacets } = {}) {
    const requested = filters(value);
    if (!requested.length) return works;
    if (!requested.some(isWorkTraitFilter)) return works.filter(work => requested.every((item) => matches(work, item)));
    // Count accepted rows while their traits are live, without retaining
    // every work's tags and edition evidence until a second pass.
    const summary = onTraitFacets && createWorkTraitSummary();
    const matchTags = prepareWorkTagFilters(requested);
    const matchJasna = prepareJasnaFilters(requested);
    const filtered = works.filter((work) => {
      let workTraits;
      const accepted = requested.every((item) => !isWorkTraitFilter(item) ? matches(work, item)
        : matchesWorkTraitFilter(workTraits ??= traits(work), item, matchTags, matchJasna) === true);
      if (accepted) summary?.add(work, workTraits);
      return accepted;
    });
    if (summary) onTraitFacets(summary.result());
    return filtered;
  }

  function facets(works = []) {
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
      if (work.remotePrefixOnly || infoRow || Number(work.infoCount || 0) > 0) counts.info += 1;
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
