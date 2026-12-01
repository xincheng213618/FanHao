const MAX_ENTRIES = 64;
const MAX_RESPONSE_LENGTH = 8192;
const caches = new WeakMap();

// This cache is only used by read-only stores. SQLite reports commits by
// other connections through data_version, including writes outside this runtime.
export function readCachedShortVideoSuggestions(database, { query, media, author, limit }, read) {
  if (database.isTransaction !== false) return read();
  const cache = cacheFor(database);
  if (!cache) return read();

  const version = readVersion(cache);
  synchronizeVersion(cache, version);
  if (!Number.isInteger(version)) return read();

  const key = JSON.stringify([query, media, author, limit]);
  const saved = cache.responses.get(key);
  if (saved !== undefined) {
    cache.responses.delete(key);
    cache.responses.set(key, saved);
    return JSON.parse(saved);
  }

  const response = read();
  const latest = readVersion(cache);
  synchronizeVersion(cache, latest);
  // A commit between separate suggestion queries may change their results.
  // Leave that response uncached so the next request reads the new snapshot.
  if (latest === version) {
    const serialized = serializeSmallResponse(response);
    if (serialized !== null) {
      cache.responses.set(key, serialized);
      if (cache.responses.size > MAX_ENTRIES) cache.responses.delete(cache.responses.keys().next().value);
    }
  }
  return response;
}

function cacheFor(database) {
  let cache = caches.get(database);
  if (!cache) {
    try {
      cache = { statement: database.prepare("PRAGMA main.data_version"), version: null, responses: new Map() };
    } catch {
      return null;
    }
    caches.set(database, cache);
  }
  return cache;
}

function readVersion({ statement }) {
  try { return statement.get()?.data_version ?? null; }
  catch { return null; }
}

function synchronizeVersion(cache, version) {
  if (cache.version === version) return;
  cache.version = version;
  cache.responses.clear();
}

function serializeSmallResponse(response) {
  let length = response.query.length + response.media.length + response.author.length;
  for (const suggestion of response.suggestions) {
    for (const text of [suggestion.kind, suggestion.label, suggestion.query, suggestion.detail]) {
      if (typeof text !== "string") return null;
      length += text.length;
      if (length > MAX_RESPONSE_LENGTH) return null;
    }
  }
  const serialized = JSON.stringify(response);
  return serialized.length <= MAX_RESPONSE_LENGTH ? serialized : null;
}
