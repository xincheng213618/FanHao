export async function routeWorksMedia(req, res, url, deps) {
  const {
    library,
    mediaResponseService,
    mediaStreamService,
    notFound,
    resolveLibraryPersonByPublicId,
    resolveMissingVideoSource
  } = deps;

  const personCoverMatch = /^\/media\/person\/([^/]+)\/cover$/.exec(url.pathname);
  if (personCoverMatch && req.method === "GET") {
    const person = resolveLibraryPersonByPublicId(decodeURIComponent(personCoverMatch[1]));
    const file = person?.coverId ? library.filesById.get(person.coverId) : null;
    if (!file || file.type !== "image") {
      notFound(res);
      return true;
    }

    await mediaResponseService.servePreparedImage(res, file);
    return true;
  }

  const actorAvatarMatch = /^\/media\/actor\/([^/]+)\/avatar$/.exec(url.pathname);
  if (actorAvatarMatch && req.method === "GET") {
    return serveCatalogImage(req, res, url, actorAvatarMatch[1], mediaResponseService.serveActorAvatar);
  }

  const workCoverMatch = /^\/media\/work\/([^/]+)\/cover$/.exec(url.pathname);
  if (workCoverMatch && req.method === "GET") {
    return serveCatalogImage(req, res, url, workCoverMatch[1], mediaResponseService.serveWorkCover);
  }

  const coreImageMatch = /^\/media\/core-image\/([^/]+)$/.exec(url.pathname);
  if (coreImageMatch && req.method === "GET") {
    return serveCatalogImage(req, res, url, coreImageMatch[1], mediaResponseService.serveCoreImage);
  }

  const imageMatch = /^\/media\/image\/([^/]+)$/.exec(url.pathname);
  if (imageMatch && req.method === "GET") {
    const file = library.filesById.get(imageMatch[1]);
    if (!file || file.type !== "image") {
      notFound(res);
      return true;
    }

    await mediaResponseService.servePreparedImage(res, file);
    return true;
  }

  const transcodeMatch = /^\/media\/video\/([^/]+)\/transcode$/.exec(url.pathname);
  if (transcodeMatch && req.method === "GET") {
    const file = library.filesById.get(decodeURIComponent(transcodeMatch[1]));
    if (!file || file.type !== "video") {
      notFound(res);
      return true;
    }

    mediaStreamService.serveTranscodedVideo(req, res, file, url, { resolveMissingSource: resolveMissingVideoSource });
    return true;
  }

  const videoMatch = /^\/media\/video\/([^/]+)$/.exec(url.pathname);
  if (videoMatch && (req.method === "GET" || req.method === "HEAD")) {
    const file = library.filesById.get(decodeURIComponent(videoMatch[1]));
    if (!file || file.type !== "video") {
      notFound(res);
      return true;
    }

    const playable = deps.playbackCopy ? await deps.playbackCopy(file) : file;
    await mediaStreamService.serveVideo(req, res, {
      ...playable,
      cacheControl: "no-store"
    }, { resolveMissingSource: resolveMissingVideoSource });
    return true;
  }

  return false;
}

async function serveCatalogImage(req, res, url, encodedId, serve) {
  try {
    await serve(res, decodeURIComponent(encodedId), { version: url.searchParams.get("v") || "" });
  } catch (error) {
    if (error?.code !== "MEDIA_IMAGE_STOPPED") throw error;
    if (!req.aborted && !res.destroyed && !res.writableEnded) {
      res.writeHead(503, { "Cache-Control": "no-store", "Content-Length": 0 });
      res.end();
    }
  }
  return true;
}
