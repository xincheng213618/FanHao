import { deriveWorkTraits } from "../../../../../lib/work-traits.js";

const PERSON_FALLBACK_AVATAR_BATCH_SIZE = 48;

export function createWorkPresenterService({
  actorProfileRow,
  createActorProfileSnapshotReader,
  dbBoolOrNull,
  displayPersonForWork,
  displayWorkTitle,
  favoriteStateService,
  firstPresentValue,
  getLibrary,
  getPersonFallbackAvatarStamp = () => "",
  isGPerson,
  isCompilationWork = () => false,
  localWorkMarkers,
  manualCoverStateService,
  playbackProgressService,
  prewarmCoreWorkCovers = () => {},
  prewarmWorkInfoDetails = () => {},
  preferredPersonDisplayName,
  proxiedRemoteImageUrl,
  publicActorProfile,
  publicActorProfileSnapshot,
  publicCoreWorkCover,
  publicWorkInfoMetadata,
  publicWorkInfoSummary,
  uniqueTextArray,
  withWorkInfoReadStatus = (callback) => ({ value: callback(), cacheable: true }),
  workInfoReadCacheable = () => true,
  workInfoFacetRow = () => null,
  workInfoDetailFacetRow = workInfoFacetRow,
  workInfoDetailRow
}) {
  const personFallbackAvatarCache = new Map();
  let personFallbackAvatarCacheStamp = "";

  function publicPersonFallbackAvatar(person) {
    return withWorkInfoReadStatus(() => loadPersonFallbackAvatar(person)).value;
  }

  function loadPersonFallbackAvatar(person) {
    const library = getLibrary();
    const stamp = getPersonFallbackAvatarStamp();
    if (personFallbackAvatarCacheStamp !== stamp) {
      personFallbackAvatarCacheStamp = stamp;
      personFallbackAvatarCache.clear();
    }
    const cacheKey = String(person?.id || "");
    if (cacheKey && personFallbackAvatarCache.has(cacheKey)) return personFallbackAvatarCache.get(cacheKey);

    const works = (person?.works || [])
      .map((workId) => library.worksById.get(workId))
      .filter((work) => work && !work.missingLocal);
    for (let offset = 0; offset < works.length; offset += PERSON_FALLBACK_AVATAR_BATCH_SIZE) {
      const batch = works.slice(offset, offset + PERSON_FALLBACK_AVATAR_BATCH_SIZE);
      const confirmedMissing = new Set();
      prewarmCoreWorkCovers(batch, { confirmedMissing });
      let cover = null;
      const unresolved = [];
      for (const work of batch) {
        cover = knownWorkCoverAvatar(work, person.id);
        if (cover) break;
        // Detail SQL gets image_url from the same work-cover rows. Skip its
        // actor, maker and preview joins only for a freshly confirmed absence.
        // An existing summary or a snapshot URL can still win in this order.
        if (confirmedMissing.has(String(work.id)) && !work.remoteCoverUrl && !work.infoSummary?.imageUrl &&
          !workInfoDetailRow(work.id, { includeMetadata: false, cachedOnly: true })?.image_url) continue;
        unresolved.push(work);
      }
      // Only earlier works can beat a known cover with their remote metadata.
      if (unresolved.length) prewarmWorkInfoDetails(unresolved);
      for (const work of unresolved) {
        const remote = remoteWorkCoverAvatar(work, person.id);
        if (!remote) continue;
        cover = remote;
        break;
      }
      if (!cover) continue;
      const fallback = { ...cover, fallbackWorkId: cover.coverWorkId };
      if (cacheKey && workInfoReadCacheable()) personFallbackAvatarCache.set(cacheKey, fallback);
      return fallback;
    }
    if (cacheKey && workInfoReadCacheable()) personFallbackAvatarCache.set(cacheKey, null);
    return null;
  }

  function publicWorkCoverAvatar(work, personId, source = "work_cover") {
    if (!work || work.missingLocal) return null;
    return knownWorkCoverAvatar(work, personId, source) || remoteWorkCoverAvatar(work, personId, source);
  }

  function knownWorkCoverAvatar(work, personId, source = "work_cover") {
    const manualCover = manualCoverStateService.manualCoverForWork(work);
    if (manualCover?.image?.id) {
      return {
        personId: String(personId || ""),
        avatarUrl: `/media/image/${encodeURIComponent(manualCover.image.id)}`,
        sourceAvatarUrl: manualCover.image.relativePath || manualCover.image.path || "",
        source: "manual_work_cover",
        updatedAt: manualCover.record?.updatedAt || manualCover.image.modifiedAt || "",
        coverWorkId: String(work.id || "")
      };
    }

    const coreCover = publicCoreWorkCover(work.id);
    if (coreCover?.coverUrl) {
      return {
        personId: String(personId || ""),
        avatarUrl: coreCover.coverUrl,
        sourceAvatarUrl: coreCover.sourceCoverUrl || "",
        source: coreCover.source || source,
        updatedAt: coreCover.updatedAt || "",
        coverWorkId: String(work.id || "")
      };
    }

    if (work.coverId) {
      return {
        personId: String(personId || ""),
        avatarUrl: `/media/image/${encodeURIComponent(work.coverId)}`,
        sourceAvatarUrl: work.relativePath || "",
        source,
        updatedAt: work.modifiedAt || "",
        coverWorkId: String(work.id || "")
      };
    }
    return null;
  }

  function remoteWorkCoverAvatar(work, personId, source = "work_cover") {
    const infoSummary = workCardInfoSummary(work);
    const remoteUrl = proxiedRemoteImageUrl(work.remoteCoverUrl) || work.remoteCoverUrl || infoSummary?.imageUrl || "";
    if (!remoteUrl) return null;
    return {
      personId: String(personId || ""),
      avatarUrl: remoteUrl,
      sourceAvatarUrl: work.remoteCoverUrl || infoSummary?.imageUrl || "",
      source,
      updatedAt: work.modifiedAt || "",
      coverWorkId: String(work.id || "")
    };
  }

  function publicPerson(person, options = {}) {
    return personWithSnapshot(person, options, publicActorProfileSnapshot(actorProfileRow(person.id)));
  }

  function createPersonPresenter(readRow) {
    const readSnapshot = createActorProfileSnapshotReader(readRow);
    return (person, options = {}) => personWithSnapshot(person, options, readSnapshot(person.id));
  }

  function personWithSnapshot(person, options, snapshot) {
    const actorProfile = snapshot.profile;
    const avatar = snapshot.avatar;
    const fallbackAvatar = avatar?.avatarUrl || actorProfile?.avatarUrl || options.skipFallbackAvatar ? null : publicPersonFallbackAvatar(person);
    const isGSource = isGPerson(person);
    return {
      id: person.id,
      name: person.name,
      relativePath: person.relativePath,
      sourcePaths: person.sourcePaths,
      sourceCount: person.sourceCount,
      coverId: person.coverId,
      workCount: person.workCount,
      videoCount: person.videoCount,
      playableCount: person.playableCount,
      imageCount: person.imageCount,
      infoCount: person.infoCount,
      modifiedAt: person.modifiedAt,
      isGSource,
      actorMovieCount: options.actorMovieCount ?? null,
      missingLocalWorkCount: options.missingLocalWorkCount ?? null,
      avatarUrl: avatar?.avatarUrl || actorProfile?.avatarUrl || fallbackAvatar?.avatarUrl || "",
      avatarImage: avatar || fallbackAvatar,
      manualCoverWorkId: avatar?.source === "manual_person_cover" ? avatar.coverWorkId || "" : "",
      actorProfile
    };
  }

  function publicWorkAvailability(work, infoSummary = null) {
    const summary = infoSummary || work?.infoSummary || {};
    const tags = uniqueTextArray([...(summary.javdbTags || []), ...(work?.javdbTags || [])], { maxLength: 40, maxItems: 16 });
    return {
      hasMagnet: firstPresentValue(summary.hasMagnet, work?.hasMagnet, dbBoolOrNull(work?.has_magnet)),
      hasSubtitles: firstPresentValue(summary.hasSubtitles, work?.hasSubtitles, dbBoolOrNull(work?.has_subtitles)),
      isStreamable: firstPresentValue(summary.isStreamable, work?.isStreamable, dbBoolOrNull(work?.is_streamable)),
      tags
    };
  }

  function publicMediaFile(file, work = null, options = {}) {
    return {
      id: file.id,
      type: file.type,
      name: file.name,
      title: file.title,
      ext: file.ext,
      relativePath: file.relativePath,
      sourcePath: file.path,
      size: file.size,
      modifiedAt: file.modifiedAt,
      playable: file.playable,
      ...(file.type === "video" && file.jasna ? { jasna: file.jasna } : {}),
      progress: file.type === "video" && options.includeUserState !== false ? playbackProgressService.getVideoProgress(file.id, work) : null
    };
  }

  function workPerson(work, lightweightInfo) {
    return lightweightInfo
      ? getLibrary().peopleById.get(String(work.personId || "")) || null
      : displayPersonForWork(work.personId);
  }

  function localWorkPersonLabels(work, person, lightweightInfo) {
    const profileRow = person && !lightweightInfo ? actorProfileRow(person.id) : null;
    const personName = person?.name || work.personName || "";
    return {
      personName,
      personDisplayName: profileRow ? preferredPersonDisplayName(profileRow, personName) : personName,
      personAliases: publicActorProfile(profileRow)?.aliases || []
    };
  }

  function localWorkTitleFields(work) {
    return {
      title: displayWorkTitle(work.title || work.directoryName || ""),
      directoryName: displayWorkTitle(work.directoryName),
      relativePath: work.relativePath
    };
  }

  function workCardInfoSummary(work, lightweightInfo = false) {
    const infoRow = lightweightInfo ? null : workInfoDetailRow(work.id, { includeMetadata: false });
    return publicWorkInfoSummary(infoRow, work.infoSummary);
  }

  function createWorkPeopleCountPresenter({ lightweightInfo, includeMatchFields }) {
    const people = new Map();
    const labels = new Map();
    return (work) => {
      if (!people.has(work.personId)) people.set(work.personId, workPerson(work, lightweightInfo));
      const person = people.get(work.personId);
      const record = { personId: person?.id || work.personId, ...localWorkTitleFields(work) };
      if (!includeMatchFields) return record;
      // A missing catalogue name still falls back to this particular work's name.
      if (person?.name && !labels.has(person)) labels.set(person, localWorkPersonLabels(work, person, lightweightInfo));
      return {
        ...record,
        ...(labels.get(person) || localWorkPersonLabels(work, person, lightweightInfo)),
        infoSummary: workCardInfoSummary(work, lightweightInfo)
      };
    };
  }

  function publicWork(work, includeFiles = false, options = {}) {
    const markers = localWorkMarkers(work);
    const includeTraits = options.includeTraits !== false;
    const readFacetRow = options.detailFacets === true ? workInfoDetailFacetRow : workInfoFacetRow;
    if (work.missingLocal) {
      // Missing-local works have no filesystem fallback. Their cached SQL cover is
      // list-critical data, even when the rest of the person page stays lightweight.
      const coreCover = work.remotePrefixOnly ? null : work.cachedCover?.coverUrl ? work.cachedCover : publicCoreWorkCover(work.id);
      const person = workPerson(work, options.lightweightInfo);
      const profileRow = person && !options.lightweightInfo ? actorProfileRow(person.id) : null;
      const infoSummary = work.infoSummary || null;
      const base = {
        id: work.id,
        personId: person?.id || work.personId || "",
        personName: work.personName || "",
        personDisplayName: profileRow ? preferredPersonDisplayName(profileRow, person?.name || work.personName || "") : work.personName || "",
        personAliases: publicActorProfile(profileRow)?.aliases || [],
        title: displayWorkTitle(work.title || work.directoryName || "未下载作品"),
        directoryName: displayWorkTitle(work.directoryName || ""),
        relativePath: work.relativePath || "",
        localMarkers: markers,
        compilation: isCompilationWork(work),
        coverId: null,
        manualCoverId: "",
        autoCoverId: "",
        cachedCover: coreCover,
        remoteCoverUrl: coreCover?.coverUrl || proxiedRemoteImageUrl(work.remoteCoverUrl) || work.remoteCoverUrl || "",
        videoCount: 0,
        playableCount: 0,
        imageCount: 0,
        infoCount: 0,
        videoSize: 0,
        canGenerateCover: false,
        modifiedAt: work.modifiedAt || "",
        infoSummary,
        traits: includeTraits ? deriveWorkTraits(work, { ...(infoSummary || {}), trait_tags: work.remotePrefixOnly ? [] : readFacetRow(work.id)?.trait_tags || [] }) : undefined,
        availability: publicWorkAvailability(work, infoSummary),
        favorite: false,
        progress: null,
        missingLocal: true,
        ...(work.remotePrefixOnly ? { remotePrefixOnly: true } : {}),
        javdbUrl: work.javdbUrl || "",
        actorUrl: work.actorUrl || "",
        ranking: work.ranking || null
      };

      if (includeFiles) {
        base.videos = [];
        base.images = [];
        base.infos = [];
        base.infoMetadata = null;
      }

      return base;
    }

    const person = workPerson(work, options.lightweightInfo);
    const manualCover = manualCoverStateService.manualCoverForWork(work);
    const preferCoreCover = !options.lightweightInfo || options.includeCoreCovers;
    const cachedCover = !manualCover && (preferCoreCover || !work.coverId) ? publicCoreWorkCover(work.id) : null;
    const infoRow = options.lightweightInfo ? null : workInfoDetailRow(work.id, { includeMetadata: includeFiles });
    const infoSummary = publicWorkInfoSummary(infoRow, work.infoSummary);
    const facetRow = includeTraits ? readFacetRow(work.id) : null;
    const remoteCoverUrl = !manualCover && !work.coverId && !cachedCover ? infoSummary?.imageUrl || "" : "";
    const videos = work.videos || [];
    const favorite = options.includeUserState === false ? null : favoriteStateService.publicFavoriteForWork(work.id);
    const base = {
      id: work.id,
      personId: person?.id || work.personId,
      ...localWorkPersonLabels(work, person, options.lightweightInfo),
      ...localWorkTitleFields(work),
      localMarkers: markers,
      compilation: isCompilationWork(work),
      coverId: manualCover?.image.id || (cachedCover ? null : work.coverId),
      manualCoverId: manualCover?.image.id || "",
      autoCoverId: work.coverId || "",
      cachedCover,
      ...(remoteCoverUrl ? { remoteCoverUrl } : {}),
      videoCount: work.videoCount,
      playableCount: work.playableCount,
      imageCount: work.imageCount,
      infoCount: work.infoCount,
      videoSize: videos.reduce((sum, video) => sum + Number(video.size || 0), 0),
      canGenerateCover: !manualCover && !work.coverId && !cachedCover && videos.length > 0,
      modifiedAt: work.modifiedAt,
      infoSummary,
      traits: includeTraits ? deriveWorkTraits(work, { ...infoSummary, trait_tags: facetRow?.trait_tags, local_edition: facetRow?.local_edition }) : undefined,
      availability: publicWorkAvailability(work, infoSummary),
      favorite: Boolean(favorite),
      favoriteFolderId: favorite?.folderId || "",
      favoriteFolderName: favorite?.folderName || "",
      progress: options.includeUserState === false ? null : playbackProgressService.getWorkProgress(work)
    };
    if (work.ranking) base.ranking = work.ranking;

    if (includeFiles) {
      base.videos = videos.map((video) => publicMediaFile(video, work, options));
      base.images = (work.images || []).map((image) => publicMediaFile(image, work));
      base.infos = (work.infos || []).map((infoFile) => publicMediaFile(infoFile, work));
      base.infoMetadata = publicWorkInfoMetadata(infoRow);
    }

    return base;
  }

  return {
    createPersonPresenter,
    publicMediaFile,
    publicPerson,
    publicPersonFallbackAvatar,
    publicWork,
    createWorkPeopleCountPresenter,
    publicWorkAvailability,
    publicWorkCoverAvatar
  };
}
