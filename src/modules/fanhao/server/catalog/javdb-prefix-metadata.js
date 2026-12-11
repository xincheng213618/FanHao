import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { normalizeWorkCode, workCodeKey } from "../../../../../lib/code-parser.js";
import { normalizeRequestedCodePrefix, workCodePrefix } from "../works/work-code-prefix.js";

function sourceUrl(value, type) {
  if (typeof value !== "string" || value.length > 2048) return null;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password || url.port) return null;
  const javdb = /^(?:www\.)?javdb\.com$/i.test(url.hostname);
  const dmmCover = url.hostname === "pics.dmm.co.jp"
    && /^\/(?:digital|mono)\/video\/[a-z\d_-]+\/[a-z\d_-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname);
  if (type === "detail" ? !javdb || !/^\/v\/[a-z0-9]+\/?$/i.test(url.pathname)
    : !javdb && !dmmCover && !/(?:^|\.)jdbstatic\.com$/i.test(url.hostname)) return null;
  url.hash = "";
  if (type === "detail") url.search = "";
  return url.href;
}

function cleanText(value, limit) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) || null : null;
}

function metadataColumns(db) {
  return new Set(db.prepare("PRAGMA table_info(javdb_prefix_metadata)").all().map(({ name }) => name));
}

function legacyCode(key, prefix, family) {
  const legacyPrefix = family && prefix === "FC2" && key.startsWith("fc2ppv") ? "FC2-PPV" : prefix;
  const stem = legacyPrefix.replaceAll("-", "").toLowerCase();
  const suffix = key.slice(stem.length);
  if (!key.startsWith(stem) || !/^\d+[a-z0-9]*$/.test(suffix)) return "";
  const code = `${legacyPrefix}-${suffix.toUpperCase()}`;
  return workCodeKey(code) === key && workCodePrefix(code) === legacyPrefix ? code : "";
}

function parseActors(value) {
  try {
    const parsed = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((name) => typeof name === "string" && name.trim()) : [];
  } catch { return []; }
}

export function createJavdbPrefixMetadata({ databaseFile, onReadError = () => {} }) {
  let revision = 0;

  function read(keys) {
    if (!keys.size) return new Map();
    let db;
    try {
      db = new DatabaseSync(databaseFile, { readOnly: true, timeout: 100 });
      const rows = db.prepare(`SELECT j.code_key AS key, j.title, j.cover_url AS coverUrl, j.detail_url AS detailUrl,
        j.release_date AS date, j.actors FROM json_each(?) wanted
        CROSS JOIN javdb_prefix_metadata j ON j.code_key = wanted.value`).all(JSON.stringify([...keys]));
      return new Map(rows.map(({ key, actors, ...fields }) => [key, { ...fields, actors: parseActors(actors) }]));
    } catch (error) {
      if (db) onReadError(error);
      return new Map();
    } finally {
      db?.close();
    }
  }

  function readPrefix(rawPrefix, { family = false } = {}) {
    const prefix = normalizeRequestedCodePrefix(rawPrefix);
    if (!prefix) return [];
    const stem = prefix.replaceAll("-", "").toLowerCase();
    let db;
    try {
      db = new DatabaseSync(databaseFile, { readOnly: true, timeout: 100 });
      const columns = metadataColumns(db);
      if (!columns.size) return [];
      const hasPrefix = columns.has("prefix") && columns.has("code");
      const fields = "code_key AS key, title, cover_url AS coverUrl, detail_url AS detailUrl, release_date AS date, updated_at AS updatedAt, actors";
      const legacy = "code_key >= ? AND code_key < ?";
      const rangeEnd = `${stem}\uffff`;
      const rows = !hasPrefix ? db.prepare(`SELECT ${fields}, NULL AS code FROM javdb_prefix_metadata WHERE ${legacy}`).all(stem, rangeEnd)
        : db.prepare(`SELECT ${fields}, code FROM javdb_prefix_metadata WHERE prefix = ?
          OR (? = 1 AND prefix >= ? AND prefix < ?)
          OR (prefix IS NULL AND ${legacy})`).all(prefix, Number(family), `${prefix}-`, `${prefix}.`, stem, rangeEnd);
      return rows.flatMap(({ key, code, title, date, updatedAt, coverUrl, detailUrl, actors }) => {
        const canonical = code || legacyCode(key, prefix, family);
        const actual = workCodePrefix(canonical);
        if (!canonical || workCodeKey(canonical) !== key || (actual !== prefix && !(family && actual.startsWith(`${prefix}-`)))) return [];
        return [{ key, code: canonical, title, date, updatedAt, coverUrl: sourceUrl(coverUrl, "cover"),
          detailUrl: sourceUrl(detailUrl, "detail"), actors: parseActors(actors) }];
      });
    } catch (error) {
      if (!db && !existsSync(databaseFile)) return [];
      onReadError(error);
      return null;
    } finally {
      db?.close();
    }
  }

  async function save(prefix, items, signal) {
    const byCode = new Map();
    for (const item of items) {
      const code = normalizeWorkCode(item.code);
      if (workCodePrefix(code) !== prefix) continue;
      const key = workCodeKey(code);
      const title = cleanText(item.title, 500);
      const coverUrl = sourceUrl(item.coverUrl, "cover");
      const detailUrl = sourceUrl(item.detailUrl, "detail");
      if (!title && !coverUrl && !detailUrl) continue;
      const date = typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? item.date : null;
      const actors = Array.isArray(item.actors) ? [...new Set(item.actors.map((name) => cleanText(name, 120)).filter(Boolean))].slice(0, 40) : [];
      const row = { code, title, coverUrl, detailUrl, date, actors: actors.length ? JSON.stringify(actors) : null };
      const previous = byCode.get(key);
      if (previous) {
        for (const [field, value] of Object.entries(row)) if (value !== null) previous[field] = value;
      } else byCode.set(key, row);
    }
    if (!byCode.size) return { works: 0, covers: 0 };
    await mkdir(path.dirname(databaseFile), { recursive: true });
    signal?.throwIfAborted();
    const db = new DatabaseSync(databaseFile, { timeout: 3000 });
    try {
      const updatedAt = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS javdb_prefix_metadata (
          code_key TEXT PRIMARY KEY, title TEXT, cover_url TEXT, detail_url TEXT, release_date TEXT, actors TEXT,
          updated_at TEXT NOT NULL, code TEXT, prefix TEXT
        )`);
        const columns = metadataColumns(db);
        if (!columns.has("code")) db.exec("ALTER TABLE javdb_prefix_metadata ADD COLUMN code TEXT");
        if (!columns.has("prefix")) db.exec("ALTER TABLE javdb_prefix_metadata ADD COLUMN prefix TEXT");
        db.exec("CREATE INDEX IF NOT EXISTS javdb_prefix_metadata_by_prefix ON javdb_prefix_metadata(prefix)");
        const upsert = db.prepare(`INSERT INTO javdb_prefix_metadata (code_key, title, cover_url, detail_url, release_date, actors, updated_at, code, prefix)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(code_key) DO UPDATE SET
            title = COALESCE(excluded.title, title), cover_url = COALESCE(excluded.cover_url, cover_url),
            detail_url = COALESCE(excluded.detail_url, detail_url), release_date = COALESCE(excluded.release_date, release_date),
            actors = COALESCE(excluded.actors, actors), updated_at = excluded.updated_at, code = excluded.code, prefix = excluded.prefix`);
        for (const [key, row] of byCode) upsert.run(key, row.title, row.coverUrl, row.detailUrl, row.date, row.actors, updatedAt, row.code, prefix);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      revision++;
    } finally {
      db.close();
    }
    return { works: byCode.size, covers: [...byCode.values()].filter(({ coverUrl }) => coverUrl).length };
  }

  return { read, readPrefix, save, revision: () => revision };
}
