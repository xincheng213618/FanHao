export function createPersonListService({
  actorProfileRow,
  actorMovieService,
  createCatalogueRowReader = () => actorProfileRow,
  getStamp = () => "",
  getLibrary,
  localWorkLinksForPeople,
  peopleScopeService,
  personMergeService
}) {
  const mainPeopleCache = new Map();

  function shouldShowPersonInMainList(person) {
    if (!person) return false;
    if (Number(person.workCount || 0) > 0) return true;
    if (actorProfileRow(person.id)) return true;
    return actorMovieService.hasMergedRows(person.id);
  }

  function mainLibraryPeople(scope = "main") {
    return mainLibraryPeopleResult(scope).people;
  }

  function includeRelatedLocalWorks(candidates, library, scope) {
    if (!localWorkLinksForPeople) return true;
    const empty = candidates.filter(({ person }) => !Number(person.workCount));
    if (!empty.length) return true;
    const groups = personMergeService.maps().groupsByCanonical;
    const members = new Map();
    for (const candidate of empty) {
      const id = String(candidate.person.id);
      members.set(id, candidate);
      for (const member of groups.get(id) || []) members.set(String(member), candidate);
    }
    const matchesScope = peopleScopeService.personWorkMatcher(scope);
    const related = new Map();
    try {
      for (const { personId, workId } of localWorkLinksForPeople([...members.keys()])) {
        const candidate = members.get(personId);
        const work = library.worksById.get(workId);
        if (!candidate || !work || !matchesScope(work)) continue;
        if (!related.has(candidate)) related.set(candidate, new Set());
        related.get(candidate).add(workId);
      }
    } catch (error) {
      console.warn("[people-local-works]", error.message);
      return false;
    }
    // Only the list projection changes. A cast credit does not transfer
    // ownership of a folder or change the set targeted by a deletion.
    for (const [candidate, ids] of related) {
      candidate.person = { ...candidate.person, works: [...ids], workCount: ids.size };
      candidate.known = true;
    }
    return true;
  }

  function mainLibraryPeopleResult(scope = "main", getProfileReader = createCatalogueRowReader) {
    const library = getLibrary();
    const normalizedScope = peopleScopeService.normalize(scope);
    const scopeStamp = peopleScopeService.cacheKey();
    const cacheKey = `${normalizedScope}:${getStamp()}:${scopeStamp}:${library.people?.length || 0}`;
    const cached = mainPeopleCache.get(cacheKey);
    if (cached) return { people: cached, cacheable: true };
    const candidates = [];
    const seen = new Set();
    let readProfile;
    const matchesScope = peopleScopeService.personMatcher?.(normalizedScope)
      || ((person) => peopleScopeService.personMatches(person, normalizedScope));
    const mergedPeople = personMergeService.records?.(library.people)
      || library.people.map((person) => personMergeService.record(person));
    for (const merged of mergedPeople) {
      if (!merged || seen.has(merged.id)) continue;
      seen.add(merged.id);
      if (!matchesScope(merged)) continue;
      const known = Number(merged.workCount || 0) > 0 || Boolean((readProfile ??= getProfileReader())(merged.id));
      candidates.push({ person: merged, known });
    }
    const linksCacheable = includeRelatedLocalWorks(candidates, library, normalizedScope);
    const pending = candidates.filter(candidate => !candidate.known);
    // One membership read per list also bounds retries while the DB is failing.
    const membership = typeof actorMovieService.hasMergedRowsResultForPeople === "function"
      ? actorMovieService.hasMergedRowsResultForPeople(pending.map(candidate => candidate.person.id))
      : { matches: new Set(pending.filter(candidate => actorMovieService.hasMergedRows(candidate.person.id))
          .map(candidate => String(candidate.person.id))), cacheable: true };
    const people = candidates.filter(candidate => candidate.known || membership.matches.has(String(candidate.person.id)))
      .map(candidate => candidate.person);
    const cacheable = linksCacheable && readProfile?.cacheable !== false && membership.cacheable !== false;
    if (cacheable) {
      mainPeopleCache.set(cacheKey, people);
      while (mainPeopleCache.size > 6) {
        mainPeopleCache.delete(mainPeopleCache.keys().next().value);
      }
    }
    return { people, cacheable };
  }

  return {
    mainLibraryPeople,
    mainLibraryPeopleResult,
    shouldShowPersonInMainList
  };
}
