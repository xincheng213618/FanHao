import path from "node:path";
import { createPathChanges } from "../library/path-changes.js";
import { PARTIAL, pathKey, VIDEO } from "../workflows/intake-files.js";

// Keep the results of the last completed pass, independent of the seed,
// actor and cover metadata. Never use them for an actual media operation.
export function createClmLocalCache({ libraryRoots, incomingRoots, watchRoot }) {
  const incoming = new Set(incomingRoots.map(pathKey));
  const paths = createPathChanges([...libraryRoots, ...incomingRoots], {
    watch: watchRoot,
    affectsListing(file, event) {
      // Only direct children of an incoming root can be new subdirectories.
      const name = path.basename(file);
      return VIDEO.test(name) || PARTIAL.test(name) || (event === "rename" && incoming.has(pathKey(path.dirname(file))));
    }
  });
  let records = new Map(), active;

  function begin(refresh) {
    paths.listen();
    paths.beginRead();
    const previous = records, next = new Map(), retry = new Set(), directories = new Set();
    const changedDownloads = new Set();
    const availability = { checkedFiles: 0, reusedFiles: 0, checkedDirectories: 0, reusedDirectories: 0 };
    function prior(file) {
      return !refresh && !paths.dirty.has(file) ? previous.get(file) : undefined;
    }
    const scan = {
      availability,
      retainSidecars(sidecars = []) {
        // An inaccessible video short-circuits subtitle checks. Keep only
        // still-indexed, unchanged paths for when the video is readable again.
        for (const { file } of sidecars) {
          const old = prior(file);
          if (old && !next.has(file) && !retry.has(file)) {
            next.set(file, old);
            availability.reusedFiles++;
          }
        }
      },
      async file(file, identity, read) {
        const previousFile = prior(file);
        if (previousFile?.identity === identity) {
          availability.reusedFiles++;
          next.set(file, previousFile);
          return previousFile.stat;
        }
        availability.checkedFiles++;
        if (identity === "download") changedDownloads.add(path.dirname(file));
        try {
          const stat = await read(file);
          next.set(file, { identity, stat });
          return stat;
        } catch (error) {
          retry.add(file);
          throw error;
        }
      },
      async entries(directory, read) {
        directories.add(directory);
        const old = prior(directory);
        if (old?.entries) {
          availability.reusedDirectories++;
          next.set(directory, { ...old });
          return old.entries;
        }
        availability.checkedDirectories++;
        try {
          const entries = await read(directory);
          next.set(directory, { entries });
          return entries;
        } catch (error) {
          retry.add(directory);
          throw error;
        }
      },
      async markers(directory, read) {
        const entry = next.get(directory);
        if (entry.markers && !changedDownloads.has(directory)) return entry.markers;
        // A download can start between enumeration and stat. Check the
        // markers after the last fresh file read in this directory.
        try {
          entry.markers = await read(directory);
          return entry.markers;
        }
        catch (error) { retry.add(directory); throw error; }
      },
      finish(publish) {
        if (active !== scan) return;
        active = null;
        if (!publish) { paths.endRead(); return; }
        records = next;
        paths.replace(next.keys(), retry, directories);
      }
    };
    active = scan;
    return scan;
  }
  return {
    begin, listen: paths.listen, invalidate: paths.invalidate,
    get pending() { return paths.dirty.size > 0; },
    close() { active = null; paths.close(); records.clear(); }
  };
}
