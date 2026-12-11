import { DatabaseSync } from "node:sqlite";
import { workCodeKey } from "../../../../../lib/code-parser.js";
import { clmStoredCode } from "./clm-work-code.js";

const SEARCH_HISTORY_LIMIT = 30;
const searchTextDecoder = new TextDecoder("utf-8", { fatal: true });

function searchKey(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^clm\d+\.top$/i.test(url.hostname) || url.pathname !== "/search"
    || url.username || url.password || url.port || !url.searchParams.get("word")) {
    throw new Error("搜索地址须为磁力猫 HTTPS 搜索页并含 word 参数。");
  }
  url.hash = "";
  url.searchParams.set("p", "1");
  url.searchParams.sort();
  return url.href;
}

function historySearch(sourceUrl) {
  let url;
  try { url = new URL(searchKey(sourceUrl)); }
  catch { return null; }
  const word = url.searchParams.get("word");
  const requestedSort = url.searchParams.get("sort");
  const sort = ["rele", "time", "hits", "length"].includes(requestedSort) ? requestedSort : "";
  url.search = new URLSearchParams({ word, p: "1" });
  if (sort) url.searchParams.set("sort", sort);
  let query = "";
  if (/^[A-Za-z0-9_+/-]+={0,2}$/.test(word)) {
    try { query = searchTextDecoder.decode(Buffer.from(word, "base64url")).trim(); }
    catch { /* The validated search URL remains reusable when its keyword cannot be decoded. */ }
  }
  const input = query && sort === "rele" && url.hostname === "clm50.top" ? query : url.href;
  return { query, input, searchUrl: url.href, key: JSON.stringify([query || word, sort || "rele"]) };
}

function historyCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function seedIdentity(seed) {
  const supplied = seed.infoHash || seed.hash;
  const magnetHash = typeof seed.magnet === "string" && /^magnet:\?/i.test(seed.magnet)
    ? new URLSearchParams(seed.magnet.slice(8)).getAll("xt")
      .map((value) => /^urn:btih:([a-f0-9]{40})$/i.exec(value)?.[1]).find(Boolean) : null;
  const hash = magnetHash || (/^[a-f0-9]{40}$/i.test(supplied || "") ? supplied : null);
  let detail = null;
  if (seed.detailUrl) {
    const url = URL.parse(seed.detailUrl);
    if (url?.protocol === "https:" && /^clm\d+\.top$/i.test(url.hostname)) {
      detail = /^\/information\/([a-z0-9-]+)\/?$/i.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
    }
  }
  return { hash: hash?.toLowerCase() ?? null, detail };
}

function mergeFields(older, newer) {
  return { ...older, ...Object.fromEntries(Object.entries(newer).filter(([, value]) => value != null && value !== "")) };
}

function visibleSeeds(rows) {
  return rows.flatMap(({ data }) => {
    const seed = JSON.parse(data);
    const code = clmStoredCode(seed);
    return code ? [{ ...seed, code }] : [];
  });
}

export function openClmCatalogStore(databasePath, { readOnly = false } = {}) {
  const db = new DatabaseSync(databasePath, { readOnly });
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
    if (!readOnly) db.exec(`
      CREATE TABLE IF NOT EXISTS clm_seeds (
        id INTEGER PRIMARY KEY, info_hash TEXT UNIQUE, code_key TEXT, data TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS clm_seeds_by_code ON clm_seeds(code_key);
      CREATE TABLE IF NOT EXISTS clm_seed_details (
        detail_id TEXT PRIMARY KEY NOT NULL, seed_id INTEGER NOT NULL REFERENCES clm_seeds(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS clm_details_by_seed ON clm_seed_details(seed_id);
      CREATE TABLE IF NOT EXISTS clm_search_runs (
        source_url TEXT NOT NULL, fetched_at TEXT NOT NULL, complete INTEGER NOT NULL, seed_count INTEGER NOT NULL,
        data TEXT NOT NULL, PRIMARY KEY (source_url, fetched_at)
      );
      CREATE INDEX IF NOT EXISTS clm_runs_by_date ON clm_search_runs(fetched_at DESC);
      CREATE TABLE IF NOT EXISTS clm_search_seeds (
        source_url TEXT NOT NULL, seed_id INTEGER NOT NULL REFERENCES clm_seeds(id) ON DELETE CASCADE,
        first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (source_url, seed_id)
      );
      CREATE INDEX IF NOT EXISTS clm_searches_by_seed ON clm_search_seeds(seed_id);
    `);

    const byHash = db.prepare("SELECT * FROM clm_seeds WHERE info_hash = ?");
    const byDetail = db.prepare(`SELECT s.* FROM clm_seed_details d
      JOIN clm_seeds s ON s.id = d.seed_id WHERE d.detail_id = ?`);
    const insertSeed = db.prepare("INSERT INTO clm_seeds (info_hash, code_key, data, updated_at) VALUES (?, ?, ?, ?)");
    const updateSeed = db.prepare("UPDATE clm_seeds SET info_hash = ?, code_key = ?, data = ?, updated_at = ? WHERE id = ?");
    const attachDetail = db.prepare(`INSERT INTO clm_seed_details (detail_id, seed_id) VALUES (?, ?)
      ON CONFLICT (detail_id) DO UPDATE SET seed_id = excluded.seed_id`);
    const moveDetails = db.prepare("UPDATE clm_seed_details SET seed_id = ? WHERE seed_id = ?");
    const deleteSeed = db.prepare("DELETE FROM clm_seeds WHERE id = ?");
    const transferSearches = db.prepare(`INSERT INTO clm_search_seeds (source_url, seed_id, first_seen, last_seen)
      SELECT source_url, ?, first_seen, last_seen FROM clm_search_seeds WHERE seed_id = ?
      ON CONFLICT (source_url, seed_id) DO UPDATE SET
        first_seen = MIN(first_seen, excluded.first_seen), last_seen = MAX(last_seen, excluded.last_seen)`);
    const observeSeed = db.prepare(`INSERT INTO clm_search_seeds (source_url, seed_id, first_seen, last_seen) VALUES (?, ?, ?, ?)
      ON CONFLICT (source_url, seed_id) DO UPDATE SET
        first_seen = MIN(first_seen, excluded.first_seen), last_seen = MAX(last_seen, excluded.last_seen)`);
    const insertRun = db.prepare(`INSERT INTO clm_search_runs (source_url, fetched_at, complete, seed_count, data) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (source_url, fetched_at) DO UPDATE SET complete = excluded.complete, seed_count = excluded.seed_count, data = excluded.data`);
    const runAtTime = db.prepare("SELECT complete FROM clm_search_runs WHERE source_url = ? AND fetched_at = ?");
    const latestRun = db.prepare("SELECT * FROM clm_search_runs WHERE source_url = ? ORDER BY fetched_at DESC LIMIT 1");
    const lastComplete = db.prepare("SELECT fetched_at FROM clm_search_runs WHERE source_url = ? AND complete = 1 ORDER BY fetched_at DESC LIMIT 1");
    const latestArchiveRun = db.prepare("SELECT * FROM clm_search_runs ORDER BY fetched_at DESC, source_url LIMIT 1");
    const searchRuns = db.prepare(`SELECT source_url, fetched_at, complete, seed_count, data
      FROM clm_search_runs ORDER BY fetched_at DESC, source_url`);
    const archiveSeeds = db.prepare("SELECT data FROM clm_seeds ORDER BY id");
    const searchSeeds = db.prepare(`SELECT s.data FROM clm_search_seeds q JOIN clm_seeds s ON s.id = q.seed_id
      WHERE q.source_url = ? ORDER BY q.first_seen, s.id`);
    const codeSeeds = db.prepare("SELECT data FROM clm_seeds WHERE code_key = ? ORDER BY updated_at DESC, id");
    function storeSeed(resource, observedAt, seen) {
      const code = clmStoredCode(resource);
      if (!code) return null;
      const { hash, detail } = seedIdentity(resource);
      if (!hash && !detail) return null;
      const knownHash = hash ? byHash.get(hash) : null;
      const knownDetail = detail ? byDetail.get(detail) : null;
      const matchesDetail = knownDetail && (!hash || !knownDetail.info_hash || knownDetail.info_hash === hash);
      const known = knownHash || (matchesDetail ? knownDetail : null);
      let data = known ? JSON.parse(known.data) : {};
      let updatedAt = known?.updated_at ?? observedAt;
      if (knownHash && matchesDetail && knownDetail.id !== knownHash.id) {
        const otherData = JSON.parse(knownDetail.data);
        data = knownDetail.updated_at > updatedAt ? mergeFields(data, otherData) : mergeFields(otherData, data);
        if (knownDetail.updated_at > updatedAt) updatedAt = knownDetail.updated_at;
        transferSearches.run(knownHash.id, knownDetail.id);
        moveDetails.run(knownHash.id, knownDetail.id);
        deleteSeed.run(knownDetail.id);
        seen.delete(knownDetail.id);
      }

      const infoHash = hash ?? known?.info_hash ?? null;
      const observed = { ...resource, code };
      data = observedAt >= updatedAt || !clmStoredCode(data) ? mergeFields(data, observed) : mergeFields(observed, data);
      data.infoHash = infoHash ?? "";
      const codeKey = workCodeKey(data.code);
      const encoded = JSON.stringify(data);
      if (observedAt > updatedAt) updatedAt = observedAt;
      const seedId = known?.id ?? insertSeed.run(infoHash, codeKey, encoded, updatedAt).lastInsertRowid;
      if (known) updateSeed.run(infoHash, codeKey, encoded, updatedAt, seedId);
      if (detail) attachDetail.run(detail, seedId);
      return seedId;
    }

    function buildResult(sourceUrl, latest, rows, isArchive = false) {
      const resources = visibleSeeds(rows);
      const archive = isArchive ? resources : visibleSeeds(archiveSeeds.all());
      const candidates = resources.filter(({ is4k }) => is4k);
      const fetchedAt = latest?.fetched_at ?? null;
      const completeFetchedAt = sourceUrl ? lastComplete.get(sourceUrl)?.fetched_at ?? null : null;
      const stats = latest ? JSON.parse(latest.data) : {};
      return {
        ...stats, sourceUrl, fetchedAt, completeFetchedAt,
        complete: latest?.complete === 1, resources, candidates,
        totalStored: archive.length,
        totalStoredWorks: new Set(archive.map(({ code }) => workCodeKey(code))).size,
        archiveResourceCount: resources.length,
        latestResourceCount: latest?.seed_count ?? 0
      };
    }

    function readSearch(sourceUrl) {
      const key = searchKey(sourceUrl);
      return readSnapshot(() => buildResult(key, latestRun.get(key), searchSeeds.all(key)));
    }

    function readSnapshot(read) {
      db.exec("BEGIN");
      try { return read(); }
      finally { db.exec("COMMIT"); }
    }

    return {
      recordSearch(sourceUrl, result, fetchedAt = new Date()) {
        const key = searchKey(sourceUrl);
        const stamp = new Date(fetchedAt).toISOString();
        const { resources, candidates, ...metadata } = result;
        const records = resources ?? candidates;
        if (!Array.isArray(records)) throw new TypeError("抓取结果缺少种子记录。");
        db.exec("BEGIN IMMEDIATE");
        try {
          const complete = result.complete === true;
          if (complete || runAtTime.get(key, stamp)?.complete !== 1) {
            const seen = new Set();
            for (const resource of records) {
              const seedId = storeSeed(resources ? resource : { is4k: true, ...resource }, stamp, seen);
              if (seedId != null) {
                seen.add(seedId);
                observeSeed.run(key, seedId, stamp, stamp);
              }
            }
            insertRun.run(key, stamp, Number(complete), seen.size, JSON.stringify(metadata));
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        return readSearch(sourceUrl);
      },
      readSearch,
      readAll() {
        return readSnapshot(() => {
          const latest = latestArchiveRun.get();
          return buildResult(latest?.source_url ?? null, latest, archiveSeeds.all(), true);
        });
      },
      readHistory() {
        const history = [];
        const seen = new Set();
        for (const row of searchRuns.iterate()) {
          const search = historySearch(row.source_url);
          if (!search || seen.has(search.key)) continue;
          let metadata;
          try { metadata = JSON.parse(row.data); }
          catch { continue; }
          const typedQuery = typeof metadata?.captureQuery === "string" ? metadata.captureQuery.trim() : "";
          history.push({
            query: typedQuery || search.query || search.searchUrl,
            input: typedQuery || search.input,
            searchUrl: search.searchUrl,
            fetchedAt: row.fetched_at,
            pagesFetched: historyCount(metadata?.pagesFetched),
            reportedPages: historyCount(metadata?.reportedPages),
            reportedTotal: historyCount(metadata?.reportedTotal),
            seedCount: row.seed_count,
            complete: row.complete === 1
          });
          seen.add(search.key);
          if (history.length === SEARCH_HISTORY_LIMIT) break;
        }
        return history;
      },
      findByCode(code) {
        const key = workCodeKey(code);
        return key ? visibleSeeds(codeSeeds.all(key)) : [];
      },
      close() { db.close(); }
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
