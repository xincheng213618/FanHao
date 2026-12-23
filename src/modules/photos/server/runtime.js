import { routePhotosApi } from "./routes.js";
import { createPhotosSettingsProvider } from "./settings.js";
import { createPhotoCatalogService } from "./photo-catalog-service.js";
import { createPhotoCatalogReads } from "./photo-catalog-reads.js";
import { createPhotoCatalogIntake } from "./photo-catalog-intake.js";
import { createPhotoCoverWarmJob } from "./photo-cover-warm-job.js";

export function createPhotosRuntime(deps) {
  const settings = createPhotosSettingsProvider(deps);
  const catalog = deps.getImageGalleryDb && createPhotoCatalogService({
    getImageGalleryDb: deps.getImageGalleryDb,
    photoSetById: deps.photoSetService.byId,
    resolvePersonId: deps.resolvePersonId
  });
  const catalogIntake = catalog && createPhotoCatalogIntake({
    catalog,
    getPhotoSets: deps.getPhotoSets,
    describePhotoCollection: deps.imageLibraryService.describePhotoCollection,
    archivePath: deps.photoSetService.archivePath,
    loadPublicSource: deps.loadPublicPhotoSource
  });
  const coverWarmJob = deps.getPhotoCoverWarmPlan && createPhotoCoverWarmJob({
    getDb: deps.getImageGalleryDb,
    buildPlan: deps.getPhotoCoverWarmPlan,
    warmCover: deps.photoSetService.warmImageCover
  });
  const catalogReads = catalog && createPhotoCatalogReads(catalog);
  const routeDeps = { ...deps, catalog, catalogReads, catalogIntake, coverWarmJob };

  async function routeApi(req, res, url) {
    return routePhotosApi(req, res, url, routeDeps);
  }

  async function routeMedia(req, res, url) {
    if (/^\/photo\/maintenance\/?$/.test(url.pathname) && ["GET", "HEAD"].includes(req.method)) {
      if (deps.requireLocalAdmin(req, res)) await deps.serveStatic(req, res, "/modules/photos/maintenance/index.html");
      return true;
    }

    const mangaCoverMatch = /^\/media\/manga-cover\/([^/]+)$/.exec(url.pathname);
    if (mangaCoverMatch && ["GET", "HEAD"].includes(req.method)) {
      await deps.mangaService.serveCover(req, res, mangaCoverMatch[1]);
      return true;
    }

    const photoSetCoverMatch = /^\/media\/gallery-cover\/([^/]+)$/.exec(url.pathname);
    if (photoSetCoverMatch && req.method === "GET") {
      const fallback = url.searchParams.get("fallback");
      await deps.photoSetService.serveCover(res, decodeURIComponent(photoSetCoverMatch[1]), {
        fallback: fallback === "empty" ? "empty" : fallback === "1",
        ...(url.searchParams.has("cover") ? { revision: url.searchParams.get("cover") } : {})
      });
      return true;
    }

    const mangaImageMatch = /^\/media\/manga\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (mangaImageMatch && req.method === "GET") {
      await deps.mangaService.serveImage(res, mangaImageMatch[1], mangaImageMatch[2], mangaImageMatch[3]);
      return true;
    }

    const photoSetImageMatch = /^\/media\/gallery\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    if (photoSetImageMatch && req.method === "GET") {
      const revision = url.searchParams.get("archive");
      if (revision !== null) {
        // The inline image response sets its cache policy after verification.
        res.setHeader("Cache-Control", "no-store");
        if (!/^[a-f0-9]{24}$/u.test(revision)) {
          deps.sendJson(res, 400, { error: "归档图片版本无效" });
          return true;
        }
      }
      const preview = url.searchParams.get("preview") === "1";
      await deps.photoSetService.serveImage(res, photoSetImageMatch[1], photoSetImageMatch[2], revision ?? undefined, { preview });
      return true;
    }

    const photoVideoMatch = /^\/media\/gallery-archive-video\/([^/]+)\/([a-f0-9]{32})$/.exec(url.pathname);
    if (photoVideoMatch && ["GET", "HEAD"].includes(req.method)) {
      try {
        await deps.photoSetService.serveVideo(req, res, decodeURIComponent(photoVideoMatch[1]), photoVideoMatch[2]);
      } catch (error) {
        if (!res.destroyed && !res.writableEnded) {
          if (res.headersSent) res.destroy();
          else deps.sendJson(res, error.statusCode || 500, { error: error.statusCode ? error.message : "归档视频读取失败" });
        }
      }
      return true;
    }

    return false;
  }

  return { routeApi, routeMedia, settings,
    start: async () => {
      await catalogReads?.start();
      await deps.photoSetService.start?.();
      await deps.mangaService?.startChapterReads?.();
      coverWarmJob?.start();
    },
    beginStop: () => {
      catalogReads?.beginStop();
      coverWarmJob?.beginStop();
      deps.mangaService?.beginStopChapterReads?.();
      deps.photoSetService.beginStop?.();
    },
    stop: async () => {
      catalogIntake?.clear();
      const stopMangaReaders = async () => {
        const draining = deps.mangaService?.stopChapterReads?.();
        deps.mangaService?.clearReaderLookupCaches?.();
        await draining;
      };
      const stopPhotoReaders = async () => {
        await deps.photoSetService.stop?.();
        await coverWarmJob?.stop();
        deps.releasePhotoSetLookup?.();
      };
      const stopped = await Promise.allSettled([stopMangaReaders(), stopPhotoReaders(), catalogReads?.stop()]);
      const errors = stopped.filter(result => result.status === "rejected").map(result => result.reason);
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, "Reader services have not finished stopping");
    }
  };
}
