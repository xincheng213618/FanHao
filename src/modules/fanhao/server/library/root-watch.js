import fs from "node:fs";
import path from "node:path";

// The LTX indexer, duplicate list and seed catalog share one recursive OS watch.
// Keep it alive only while a consumer needs it, including during shutdown.
const watches = new Map();

export function watchLibraryRoot(root, onChange, onLost) {
  const absolute = path.resolve(root);
  const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
  let entry = watches.get(key);
  if (!entry) {
    const subscribers = new Set();
    const watcher = fs.watch(absolute, { recursive: true, persistent: false }, (event, name) => {
      for (const listener of subscribers) listener.onChange(event, name);
    });
    entry = { watcher, subscribers };
    watches.set(key, entry);
    watcher.on("error", () => watcher.close());
    watcher.on("close", () => {
      if (watches.get(key) === entry) watches.delete(key);
      for (const listener of subscribers) listener.onLost();
      subscribers.clear();
    });
  }
  const listener = { onChange, onLost };
  entry.subscribers.add(listener);
  return {
    close() {
      if (!entry.subscribers.delete(listener) || entry.subscribers.size) return;
      watches.delete(key);
      entry.watcher.close();
    }
  };
}
