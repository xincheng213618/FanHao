export function createPeopleScopeService({
  getLibrary,
  getRevision = () => "",
  isMainExcludedWork = () => false,
  mergedPersonRecord,
  mergedPersonRecords,
  pathWithinRoot,
  sourcePathToAbsolute,
  mainExcludedRoots = [],
  westernRoots
}) {
  let peopleScopeIndexCache = null;
  let revision = 0;

  function normalize(value) {
    return String(value || "").trim().toLowerCase() === "western" ? "western" : "main";
  }

  function absolutePathWithinAnyRoot(absolutePath, roots) {
    return Boolean(absolutePath && roots.some((rootPath) => pathWithinRoot(absolutePath, rootPath)));
  }

  function sourcePathWithinAnyRoot(sourcePath, roots) {
    return roots.length > 0 && absolutePathWithinAnyRoot(sourcePathToAbsolute(sourcePath), roots);
  }

  function sourcePathInWesternRoots(sourcePath) {
    return sourcePathWithinAnyRoot(sourcePath, westernRoots);
  }

  function someWorkPath(work, matches) {
    if (matches(work?.relativePath)) return true;
    const matchesFile = file => matches(file.relativePath || file.path);
    return (work?.videos || []).some(matchesFile)
      || (work?.images || []).some(matchesFile)
      || (work?.infos || []).some(matchesFile);
  }

  function workInRoots(work, roots) {
    return roots.length > 0 && someWorkPath(work, sourcePath => sourcePathWithinAnyRoot(sourcePath, roots));
  }

  function workScopeFlags(work) {
    let western = false;
    let excluded = Boolean(isMainExcludedWork(work));
    const checkWestern = westernRoots.length > 0;
    const checkExcluded = mainExcludedRoots.length > 0 && !excluded;
    if (checkWestern || checkExcluded) {
      // Normalize each candidate once for both root sets.
      someWorkPath(work, sourcePath => {
        const absolutePath = sourcePathToAbsolute(sourcePath);
        if (!western && checkWestern) western = absolutePathWithinAnyRoot(absolutePath, westernRoots);
        if (!excluded && checkExcluded) excluded = absolutePathWithinAnyRoot(absolutePath, mainExcludedRoots);
        return (western || !checkWestern) && (excluded || !checkExcluded);
      });
    }
    return { western, excluded };
  }

  function personInRoots(person, roots) {
    const library = getLibrary();
    const paths = [person?.relativePath, ...(person?.sourcePaths || [])].filter(Boolean);
    if (paths.some((sourcePath) => sourcePathWithinAnyRoot(sourcePath, roots))) return true;
    return (person?.works || []).some((workId) => workInRoots(library.worksById.get(workId), roots));
  }

  function cacheKey() {
    const library = getLibrary();
    return [
      library.scannedAt || "",
      library.people?.length || 0,
      library.worksById?.size || 0,
      library.totals?.videos || 0,
      library.totals?.images || 0,
      library.totals?.infoFiles || 0,
      westernRoots.join("|"),
      mainExcludedRoots.join("|"),
      getRevision(),
      revision
    ].join("::");
  }

  function index() {
    const key = cacheKey();
    if (peopleScopeIndexCache?.key === key) return peopleScopeIndexCache.index;

    const library = getLibrary();
    const westernWorkIds = new Set();
    const mainExcludedWorkIds = new Set();
    const knownWorkIds = new Set();
    for (const work of library.worksById.values()) {
      const workId = String(work?.id || "");
      if (!workId) continue;
      knownWorkIds.add(workId);
      const { western, excluded } = workScopeFlags(work);
      if (western) westernWorkIds.add(workId);
      if (excluded) mainExcludedWorkIds.add(workId);
    }

    // Historical core rows may contain mojibake local paths. When a person is
    // sourced only from an excluded media root, use that trusted person source
    // to exclude every linked work even if the old work path cannot be decoded.
    const mainExcludedPersonIds = new Set();
    const mergedPeople = mergedPersonRecords?.(library.people) || library.people.map((person) => mergedPersonRecord(person));
    for (const merged of mergedPeople) {
      const paths = [merged?.relativePath, ...(merged?.sourcePaths || [])].filter(Boolean);
      const hasMainExcludedPath = paths.some((sourcePath) => sourcePathWithinAnyRoot(sourcePath, mainExcludedRoots));
      const hasMainEligiblePath = paths.some((sourcePath) => !sourcePathWithinAnyRoot(sourcePath, mainExcludedRoots));
      if (!hasMainExcludedPath || hasMainEligiblePath) continue;
      const excludedPersonId = String(merged?.id || "");
      if (excludedPersonId) mainExcludedPersonIds.add(excludedPersonId);
      for (const workId of merged?.works || []) {
        const normalizedWorkId = String(workId || "");
        if (knownWorkIds.has(normalizedWorkId)) mainExcludedWorkIds.add(normalizedWorkId);
      }
    }
    for (const work of library.worksById.values()) {
      const workId = String(work?.id || "");
      if (workId && mainExcludedPersonIds.has(String(work?.personId || ""))) {
        mainExcludedWorkIds.add(workId);
      }
    }

    const westernPersonIds = new Set();
    const mainPersonIds = new Set();
    const knownPersonIds = new Set();
    const seen = new Set();
    for (const merged of mergedPeople) {
      const personId = String(merged?.id || "");
      if (!personId || seen.has(personId)) continue;
      seen.add(personId);
      knownPersonIds.add(personId);

      const paths = [merged.relativePath, ...(merged.sourcePaths || [])].filter(Boolean);
      const hasWesternPath = paths.some(sourcePathInWesternRoots);
      const hasMainExcludedPath = paths.some((sourcePath) => sourcePathWithinAnyRoot(sourcePath, mainExcludedRoots));
      const hasMainEligiblePath = paths.some((sourcePath) => !sourcePathWithinAnyRoot(sourcePath, mainExcludedRoots));
      const workIds = (merged.works || []).map((workId) => String(workId || "")).filter(Boolean);
      const hasWesternWork = workIds.some((workId) => westernWorkIds.has(workId));
      const hasMainExcludedWork = workIds.some((workId) => mainExcludedWorkIds.has(workId));
      const hasMainEligibleWork = workIds.some(
        (workId) => knownWorkIds.has(workId) && !mainExcludedWorkIds.has(workId)
      );
      const isWestern = hasWesternPath || hasWesternWork;
      const isMainExcludedOnly = (hasMainExcludedPath || hasMainExcludedWork) && !hasMainEligiblePath && !hasMainEligibleWork;

      if (isWestern) westernPersonIds.add(personId);
      if (!isMainExcludedOnly && !isWestern) mainPersonIds.add(personId);
    }

    const nextIndex = { westernWorkIds, mainExcludedWorkIds, mainExcludedPersonIds, knownWorkIds, westernPersonIds, mainPersonIds, knownPersonIds };
    peopleScopeIndexCache = { key, index: nextIndex };
    return nextIndex;
  }

  function personMatches(person, scope) {
    return personMatchesInScope(person, normalize(scope), index());
  }

  function personMatchesInScope(person, normalizedScope, scopeIndex) {
    const personId = String(person?.id || "");
    if (personId && scopeIndex.knownPersonIds.has(personId)) {
      return normalizedScope === "western"
        ? scopeIndex.westernPersonIds.has(personId)
        : scopeIndex.mainPersonIds.has(personId);
    }
    const isWestern = personInRoots(person, westernRoots);
    return normalizedScope === "western" ? isWestern : !isWestern;
  }

  function workMatches(work, scope) {
    return workMatchesInScope(work, normalize(scope), index());
  }

  function workMatchesInScope(work, normalizedScope, scopeIndex) {
    const workId = String(work?.id || "");
    if (normalizedScope === "main") {
      if (workId && scopeIndex.knownWorkIds.has(workId)) return !scopeIndex.mainExcludedWorkIds.has(workId);
      return !isMainExcludedWork(work) && !workInRoots(work, mainExcludedRoots);
    }
    if (workId && scopeIndex.knownWorkIds.has(workId)) {
      return scopeIndex.westernWorkIds.has(workId);
    }
    return workInRoots(work, westernRoots);
  }

  // A synchronous batch shares one index revision. Empty batches do not load it.
  function matcher(matches, scope) {
    const normalizedScope = normalize(scope);
    let scopeIndex;
    return (entry) => matches(entry, normalizedScope, scopeIndex ??= index());
  }

  function workMatchesDirect(work, scope) {
    return normalize(scope) === "main"
      ? !isMainExcludedWork(work) && !workInRoots(work, mainExcludedRoots)
      : workInRoots(work, westernRoots);
  }

  function personWorkMatcher(scope) {
    const normalizedScope = normalize(scope);
    return matcher((work, requestedScope, scopeIndex) => workMatchesInScope(work, requestedScope, scopeIndex)
      && (requestedScope !== "main" || !workMatchesInScope(work, "western", scopeIndex)), normalizedScope);
  }

  function invalidate() {
    peopleScopeIndexCache = null;
    revision += 1;
  }

  return {
    cacheKey,
    index,
    invalidate,
    normalize,
    personInRoots,
    personMatcher: (scope) => matcher(personMatchesInScope, scope),
    personMatches,
    personWorkMatcher,
    sourcePathInWesternRoots,
    sourcePathWithinAnyRoot,
    workInRoots,
    workMatcher: (scope) => matcher(workMatchesInScope, scope),
    workMatches,
    workMatchesDirect
  };
}
