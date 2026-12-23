import { routeContentIndexApi } from "./routes.js";
import { createMangaListWorkerClient } from "./manga-list-worker-client.js";
import { createArchiveTaskPool, archiveStoppedError } from "../../../platform/server/archive-task-pool.js";
import { readSnapshot } from "../../../platform/server/snapshot-read.js";

export function createContentIndexRuntime(deps) {
  const mangaListWorker = deps.mangaListConfig ? createMangaListWorkerClient(deps.mangaListConfig) : null;
  const analysis = createArchiveTaskPool({ concurrency: 1, capacity: 8, stopTimeoutMs: 30000 });
  let cached;
  function readAnalysis(source) {
    if (!analysis.isAccepting()) throw archiveStoppedError();
    const key = JSON.stringify([source.path, source.revision]);
    if (cached?.key === key) return cached.read;
    const url = new URL("./photo-analysis-worker.js", import.meta.url);
    const read = analysis.run(key, ({ signal }) => readSnapshot(url, source, signal));
    cached = { key, read };
    read.catch(() => { if (cached?.read === read) cached = null; });
    return read;
  }
  const routeDeps = { ...deps, mangaListWorker, readAnalysis };
  return {
    routeApi(req, res, url) {
      return routeContentIndexApi(req, res, url, routeDeps);
    },
    start: () => Promise.all([mangaListWorker?.start(), analysis.start()]),
    beginStop() {
      cached = null;
      analysis.beginStop();
      mangaListWorker?.beginStop();
    },
    stop() {
      cached = null;
      return Promise.all([analysis.stop(), mangaListWorker?.stop()]);
    }
  };
}
