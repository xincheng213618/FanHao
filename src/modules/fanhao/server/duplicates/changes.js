import path from "node:path";
import { watchLibraryRoot } from "../library/root-watch.js";

const key = file => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
const unchanged = (a, b) => a.id === b.id && a.workId === b.workId && a.fileId === b.fileId
  && a.path === b.path && a.name === b.name && a.size === b.size && a.modifiedAt === b.modifiedAt;

// Only availability is reused. Names, probes, tags, group membership and
// ordering always come from the current database snapshot.
export function createDuplicateChanges(roots, { watch = watchLibraryRoot, retryMs = 30_000 } = {}) {
  const unique = [...new Set(roots.map(key))];
  const top = unique.filter(root => !unique.some(other => other !== root && root.startsWith(other.endsWith(path.sep) ? other : other + path.sep)));
  const watchers = new Map(), retry = new Map();
  let records = new Map(), affected = new Map(), dirty = new Set(), duringRead;

  function invalidate(location) {
    const changed = key(location);
    // A rename may report just the containing directory. The reverse index
    // also covers missing descendants so a restored folder becomes visible.
    for (const file of affected.get(changed) || []) dirty.add(file);
    if (duringRead) duringRead.add(changed);
  }
  function listen() {
    for (const root of top) {
      if (watchers.has(root) || retry.get(root) > Date.now()) continue;
      try {
        const subscription = watch(root, (_event, name) => {
          invalidate(name ? path.resolve(root, name) : root);
        }, () => {
          watchers.delete(root);
          retry.set(root, 0);
          invalidate(root);
        });
        watchers.set(root, subscription);
        // A completed reconnect may have missed edits while offline. Failed
        // retries alone must not force another scan of the same volume.
        if (retry.delete(root)) invalidate(root);
      } catch {
        retry.set(root, Date.now() + retryMs);
      }
    }
  }

  function replace(snapshot, verified) {
    const next = new Map(), paths = new Map(), pending = new Set();
    for (const group of snapshot.groups) {
      for (const file of group.files) {
        const old = records.get(file.path);
        if (!verified) {
          if (old && !dirty.has(file.path) && unchanged(old, file)) {
            file.availabilityStatus = old.availabilityStatus;
            file.availabilityError = old.availabilityError;
          } else pending.add(file.path);
        }
        next.set(file.path, file);
        let location = key(file.path);
        for (;;) {
          if (!paths.has(location)) paths.set(location, []);
          paths.get(location).push(file.path);
          const parent = path.dirname(location);
          if (parent === location) break;
          location = parent;
        }
      }
    }
    records = next;
    affected = paths;
    dirty = pending;
    // Events delivered while the worker was reading must survive its result,
    // including for new files which did not exist in the previous snapshot.
    const changes = duringRead;
    duringRead = null;
    for (const changed of changes || []) invalidate(changed);
  }

  function close() {
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    records.clear();
    affected.clear();
    dirty.clear();
    duringRead = null;
  }
  return {
    listen, replace, close,
    reconcile(files) {
      for (const file of files) {
        const previous = records.get(file.path);
        if (previous && previous.availabilityStatus !== file.availabilityStatus) invalidate(file.path);
      }
    },
    beginRead() { duringRead = new Set(); },
    endRead() { duringRead = null; },
    get count() { return records.size; },
    get pending() { return dirty.size; },
    pendingFiles() { return [...dirty].map(file => records.get(file)); }
  };
}
