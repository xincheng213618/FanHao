import fs from "node:fs/promises";
import path from "node:path";
import { isJasnaCandidate } from "../../../../../lib/jasna-metadata.js";
import { matchesIndexedVideo } from "../../../../platform/server/video-probe-service.js";

function inside(file, root) {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Share the low-priority playback probe pool. Only one outstanding read,
// and publish in batches so a cold library doesn't invalidate every query.
export async function backfillJasna({ getLibrary, roots, videoProbeService, onMetadataChanged, signal }) {
  const library = getLibrary();
  const candidates = [];
  for (const work of library.worksById.values()) {
    for (const file of work.videos || []) {
      if (file.jasna === undefined && file.path && isJasnaCandidate(file)) candidates.push(file);
    }
  }
  candidates.sort((a, b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)));
  const realRoots = new Map();
  let dirty = false;
  let busy = false;
  let publishedAt = 0;
  const current = () => !signal.aborted && library === getLibrary();
  for (const file of candidates) {
    if (!current()) return;
    const root = roots.find((value) => inside(file.path, value));
    if (!root || !file.size || !file.modifiedAt) continue;
    try {
      if (!realRoots.has(root)) realRoots.set(root, await fs.realpath(root).catch(() => null));
      const realRoot = realRoots.get(root);
      if (!realRoot || !inside(await fs.realpath(file.path), realRoot)) continue;
      const stat = await fs.lstat(file.path);
      if (!current() || !stat.isFile() || !matchesIndexedVideo(file, stat)) continue;
      const probe = await videoProbeService.probeCachedAsync(file, { verifiedStat: stat, background: true });
      if (!current() || probe?.jasna === undefined) continue;
      file.jasna = probe.jasna;
      if (file.jasna) dirty = true;
    } catch (error) {
      if (error.code === "PROBE_STOPPED") break;
      if (error.code === "PROBE_BUSY") {
        busy = true;
        break;
      }
      // Offline or changing files are retried on the next sweep.
    }
    if (dirty && Date.now() - publishedAt >= 30_000) {
      onMetadataChanged();
      publishedAt = Date.now();
      dirty = false;
    }
  }
  if (dirty && current()) onMetadataChanged();
  return { busy };
}
