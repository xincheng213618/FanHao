import { createPathChanges } from "../library/path-changes.js";

const unchanged = (a, b) => a.id === b.id && a.workId === b.workId && a.fileId === b.fileId
  && a.path === b.path && a.name === b.name && a.size === b.size && a.modifiedAt === b.modifiedAt;

// Only availability is reused. Names, probes, tags, group membership and
// ordering always come from the current database snapshot.
export function createDuplicateChanges(roots, options) {
  const paths = createPathChanges(roots, options);
  let records = new Map();

  function replace(snapshot, verified) {
    const next = new Map(), pending = new Set();
    for (const group of snapshot.groups) {
      for (const file of group.files) {
        const old = records.get(file.path);
        if (!verified) {
          if (old && !paths.dirty.has(file.path) && unchanged(old, file)) {
            file.availabilityStatus = old.availabilityStatus;
            file.availabilityError = old.availabilityError;
          } else pending.add(file.path);
        }
        next.set(file.path, file);
      }
    }
    records = next;
    paths.replace(records.keys(), pending);
  }

  return {
    listen: paths.listen, replace, beginRead: paths.beginRead, endRead: paths.endRead,
    close() { paths.close(); records.clear(); },
    reconcile(files) {
      for (const file of files) {
        const previous = records.get(file.path);
        if (previous && previous.availabilityStatus !== file.availabilityStatus) paths.invalidate(file.path);
      }
    },
    get count() { return records.size; },
    get pending() { return paths.dirty.size; },
    pendingFiles() { return [...paths.dirty].map(file => records.get(file)); }
  };
}
