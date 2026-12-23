import { createArchiveTaskPool, archiveStoppedError } from "../../../platform/server/archive-task-pool.js";
import { readSnapshot } from "../../../platform/server/snapshot-read.js";

const workerUrl = new URL("./photo-catalog-read-worker.js", import.meta.url);

export function createPhotoCatalogReads(catalog) {
  const pool = createArchiveTaskPool({ concurrency: 2, capacity: 12, stopTimeoutMs: 30000 });
  function read(filters, includeFacets, signal) {
    if (!pool.isAccepting() || signal?.aborted) throw archiveStoppedError();
    // The plain indexed page reuses the owner's count cache. Full scans,
    // text search and aggregate statistics run outside the server event loop.
    const fastPage = filters && !includeFacets && !filters.q && !filters.collection &&
      !filters.person && !filters.category && !filters.scope && !filters.sort;
    const source = !fastPage && catalog.readSource();
    if (!source) return filters ? catalog.list(filters, { includeFacets }) : catalog.stats();
    const key = source.stamp ? JSON.stringify([source.path, source.stamp, filters, includeFacets]) : Symbol();
    return pool.run(key, context => readSnapshot(workerUrl, { path: source.path, filters, includeFacets }, context.signal), { signal });
  }
  return { read, start: pool.start, beginStop: pool.beginStop, stop: pool.stop };
}
