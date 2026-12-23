import path from "node:path";
import { watchLibraryRoot } from "./root-watch.js";

const key = file => process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);

// Map folder notifications back to the original indexed paths, including
// absent children. A restored directory can make several files visible.
export function createPathChanges(roots, { watch = watchLibraryRoot, retryMs = 30_000, affectsListing } = {}) {
  const unique = [...new Set(roots.map(key))];
  const top = unique.filter(root => !unique.some(other => other !== root && root.startsWith(other.endsWith(path.sep) ? other : other + path.sep)));
  const watchers = new Map(), retry = new Map();
  let affected = new Map(), listings = new Map(), dirty = new Set(), duringRead, closed = false;

  function invalidate(location, event) {
    const changed = key(location);
    // Windows also reports a "change" for the parent when one child is
    // written. Only renames or unnamed events invalidate all descendants.
    for (const file of affected.get(changed) || []) {
      if (event !== "change" || key(file) === changed) dirty.add(file);
    }
    // A new download or marker changes the directory listing, not the
    // identity of the other files alongside it.
    if (listings.size) {
      const parent = listings.get(path.dirname(changed));
      if (parent && affectsListing(changed, event)) dirty.add(parent);
    }
    if (duringRead && (event !== "change" || !duringRead.has(changed))) duringRead.set(changed, event);
  }
  function listen() {
    if (closed) return;
    for (const root of top) {
      if (watchers.has(root) || retry.get(root) > Date.now()) continue;
      try {
        const subscription = watch(root, (event, name) => {
          if (name) invalidate(path.resolve(root, name), event);
          else invalidate(root);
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
  function replace(files, pending = new Set(), directories = []) {
    affected = new Map();
    listings = new Map();
    for (const directory of directories) listings.set(key(directory), directory);
    for (const file of files) {
      let location = key(file);
      for (;;) {
        if (!affected.has(location)) affected.set(location, []);
        affected.get(location).push(file);
        const parent = path.dirname(location);
        if (parent === location) break;
        location = parent;
      }
    }
    dirty = pending;
    // Replay against the new index too, including newly discovered paths.
    const events = duringRead;
    duringRead = null;
    for (const [changed, event] of events || []) invalidate(changed, event);
  }
  function close() {
    closed = true;
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
    retry.clear();
    affected.clear();
    listings.clear();
    dirty.clear();
    duringRead = null;
  }
  return {
    listen, replace, invalidate, close,
    beginRead() { duringRead = new Map(); },
    endRead() { duringRead = null; },
    get dirty() { return dirty; }
  };
}
