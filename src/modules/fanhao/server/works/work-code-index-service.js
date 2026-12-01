const LOCAL_CODE_TEXT_LIMIT = 512;
const MAX_LOCAL_CODE_TEXT_LENGTH = 96;
const LOCAL_CODE_SAMPLE_WORKS = 32;
const MIN_REPEATED_FILE_NAMES = 8;

export function createWorkCodeIndexService({
  getLibrary,
  getStamp,
  looseWorkCodeKey,
  storedWorkCodeKey,
  withWorkInfoReadStatus = null,
  workInfoRow
}) {
  let localWorkCodeIndexCache = null;
  let workCodeKeysCache = new WeakMap();
  let workCodeKeysCacheStamp = null;

  function currentWorkCodeKeysCache() {
    const stamp = getStamp();
    if (workCodeKeysCacheStamp !== stamp) {
      workCodeKeysCache = new WeakMap();
      workCodeKeysCacheStamp = stamp;
    }
    return workCodeKeysCache;
  }

  function workCodeKeys(work) {
    return readWorkCodeKeys(work, looseWorkCodeKey);
  }

  function readWorkCodeKeys(work, readKey) {
    const cache = currentWorkCodeKeysCache();
    const cached = cache.get(work);
    if (cached) return cached;
    const result = readWorkInfo(() => buildWorkCodeKeys(work, readKey));
    if (result.cacheable !== false) cache.set(work, result.value);
    return result.value;
  }

  function readWorkInfo(callback) {
    return withWorkInfoReadStatus ? withWorkInfoReadStatus(callback) : { value: callback(), cacheable: true };
  }

  function buildWorkCodeKeys(work, readKey) {
    const info = work.infoSummary?.code ? null : workInfoRow(work.id);
    const values = [
      info?.code,
      work.infoSummary?.code,
      work.title,
      work.directoryName,
      work.relativePath,
      ...(work.videos || []).flatMap((video) => [video.name, video.title, video.relativePath]),
      ...(work.images || []).flatMap((image) => [image.name, image.title]),
      ...(work.infos || []).flatMap((infoFile) => [infoFile.name, infoFile.title])
    ];

    const keys = [];
    const seen = new Set();
    for (const value of new Set(values)) {
      const key = readKey(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
    return keys;
  }

  function keySetForWorks(works = []) {
    return readWorkInfo(() => buildKeySetForWorks(works)).value;
  }

  function buildKeySetForWorks(works) {
    const keys = new Set();
    for (const work of works || []) {
      for (const codeKey of workCodeKeys(work)) keys.add(codeKey);
    }
    return keys;
  }

  function localWorkCodeIndex() {
    const library = getLibrary();
    const stamp = getStamp();
    if (localWorkCodeIndexCache?.stamp === stamp) return localWorkCodeIndexCache;
    const result = readWorkInfo(() => buildLocalWorkCodeIndex(library, stamp));
    if (result.cacheable !== false) localWorkCodeIndexCache = result.value;
    return result.value;
  }

  function buildLocalWorkCodeIndex(library, stamp) {
    const keys = new Set();
    const rows = new Map();
    const searchRows = new Map();
    const prefixRows = [];
    const parsed = hasRepeatedFileNames(library) ? new Map() : null;
    const readKey = parsed ? readReusedKey : looseWorkCodeKey;
    function readReusedKey(value) {
      if (typeof value !== "string" || value.length > MAX_LOCAL_CODE_TEXT_LENGTH) return looseWorkCodeKey(value);
      const previous = parsed.get(value);
      if (previous !== undefined) return previous;
      const code = looseWorkCodeKey(value);
      if (code !== undefined && parsed.size < LOCAL_CODE_TEXT_LIMIT) parsed.set(value, code);
      return code;
    }
    for (const work of library.worksById.values()) {
      for (const key of readWorkCodeKeys(work, readKey)) {
        keys.add(key);
        if (!rows.has(key)) rows.set(key, work);
      }
      const searchKeys = new Set([work.infoSummary?.code, work.directoryName, work.title]
        .map((value) => storedWorkCodeKey(value))
        .filter(Boolean));
      for (const key of searchKeys) {
        if (!searchRows.has(key)) searchRows.set(key, work);
        prefixRows.push({ key, work });
      }
    }
    prefixRows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    return { stamp, keys, rows, searchRows, prefixRows };
  }

  function localCodeKeys() {
    return localWorkCodeIndex().keys;
  }

  function localWorkByCodeKey() {
    return localWorkCodeIndex().rows;
  }

  function localSearchWorkByCodeKey() {
    return localWorkCodeIndex().searchRows;
  }

  function localWorksByCodePrefix(value) {
    const prefix = storedWorkCodeKey(value);
    if (!prefix) return [];
    const { prefixRows } = localWorkCodeIndex();
    let low = 0;
    let high = prefixRows.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (prefixRows[middle].key < prefix) low = middle + 1;
      else high = middle;
    }

    const works = [];
    const seen = new Set();
    for (let index = low; index < prefixRows.length; index += 1) {
      const row = prefixRows[index];
      if (!row.key.startsWith(prefix)) break;
      const workId = String(row.work.id);
      if (seen.has(workId)) continue;
      seen.add(workId);
      works.push(row.work);
    }
    return works;
  }

  function combinedLocalCodeKeys(extraKeys = new Set()) {
    const keys = new Set(localCodeKeys());
    for (const key of extraKeys || []) {
      const codeKey = storedWorkCodeKey(key);
      if (codeKey) keys.add(codeKey);
    }
    return keys;
  }

  function invalidate() {
    localWorkCodeIndexCache = null;
    workCodeKeysCache = new WeakMap();
    workCodeKeysCacheStamp = null;
  }

  return {
    combinedLocalCodeKeys,
    invalidate,
    keySetForWorks,
    localCodeKeys,
    localSearchWorkByCodeKey,
    localWorkByCodeKey,
    localWorksByCodePrefix,
    workCodeKeys
  };
}

function hasRepeatedFileNames(library) {
  const names = new Set();
  let examined = 0;
  let reused = 0;
  for (const work of library.worksById.values()) {
    for (const files of [work.videos, work.images, work.infos]) {
      const name = files?.[0]?.name;
      // Sample names that pass the parser's initial digit check.
      if (typeof name !== "string" || name.length > MAX_LOCAL_CODE_TEXT_LENGTH || !/\d/u.test(name)) continue;
      if (names.has(name) && ++reused === MIN_REPEATED_FILE_NAMES) return true;
      names.add(name);
    }
    if (++examined === LOCAL_CODE_SAMPLE_WORKS) break;
  }
  return false;
}
