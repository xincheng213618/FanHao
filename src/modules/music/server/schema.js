// Music store sub-module: schema
import { backfillMissingTrackGenres, backfillMusicLanguages } from "./backfill.js";
import {
  insertMusicPhoneticSearchRow,
  insertMusicShortSearchRow,
  MUSIC_PHONETIC_INDEX_VERSION
} from "./search.js";

const SHORT_SEARCH_TABLE = `CREATE VIRTUAL TABLE IF NOT EXISTS music_search_short USING fts5(
      track_id UNINDEXED,
      title,
      artist,
      album,
      genre,
      file_name,
      tokenize='unicode61 remove_diacritics 0'
    )`;
const PHONETIC_SEARCH_TABLE = `CREATE VIRTUAL TABLE IF NOT EXISTS music_search_phonetic USING fts5(
      track_id UNINDEXED,
      artist_id UNINDEXED,
      album_id UNINDEXED,
      title,
      artist,
      album,
      file_name,
      tokenize='unicode61 remove_diacritics 2'
    )`;

export function ensureSchema(db, options = {}) {
  if (options.configureConnection !== false) configureMusicDatabase(db, options);
  db.exec(`
    CREATE TABLE IF NOT EXISTS music_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS music_artists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_name TEXT,
      language TEXT NOT NULL DEFAULT '其他',
      source_root TEXT NOT NULL,
      source_path TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      album_count INTEGER DEFAULT 0,
      track_count INTEGER DEFAULT 0,
      duration_ms INTEGER DEFAULT 0,
      size_bytes INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_music_artists_name ON music_artists(name);
    CREATE TABLE IF NOT EXISTS music_albums (
      id TEXT PRIMARY KEY,
      artist_id TEXT NOT NULL,
      title TEXT NOT NULL,
      sort_title TEXT,
      year TEXT,
      cover_path TEXT,
      intro_path TEXT,
      intro_text TEXT,
      source_root TEXT NOT NULL,
      source_path TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      track_count INTEGER DEFAULT 0,
      duration_ms INTEGER DEFAULT 0,
      size_bytes INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_music_albums_artist ON music_albums(artist_id, title);
    CREATE INDEX IF NOT EXISTS idx_music_albums_title ON music_albums(title);
    CREATE TABLE IF NOT EXISTS music_tracks (
      id TEXT PRIMARY KEY,
      artist_id TEXT NOT NULL,
      album_id TEXT NOT NULL,
      title TEXT NOT NULL,
      sort_title TEXT,
      display_artist TEXT,
      album_title TEXT,
      track_no INTEGER,
      disc_no INTEGER,
      genre TEXT,
      language TEXT NOT NULL DEFAULT '其他',
      source_root TEXT NOT NULL,
      source_path TEXT NOT NULL UNIQUE,
      relative_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      ext TEXT NOT NULL,
      size_bytes INTEGER,
      mtime_ms INTEGER,
      duration_ms INTEGER,
      codec TEXT,
      sample_rate INTEGER,
      bit_depth INTEGER,
      channels INTEGER,
      lrc_path TEXT,
      has_lrc INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      error TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_music_tracks_artist ON music_tracks(artist_id, album_id, track_no, title);
    CREATE INDEX IF NOT EXISTS idx_music_tracks_album ON music_tracks(album_id, track_no, title);
    CREATE INDEX IF NOT EXISTS idx_music_tracks_title ON music_tracks(title);
    CREATE TABLE IF NOT EXISTS music_lyrics (
      track_id TEXT PRIMARY KEY,
      lrc_path TEXT,
      raw_text TEXT,
      parsed_json TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS music_track_state (
      track_id TEXT PRIMARY KEY,
      favorite INTEGER DEFAULT 0,
      rating INTEGER DEFAULT 0,
      position_ms INTEGER DEFAULT 0,
      duration_ms INTEGER DEFAULT 0,
      play_count INTEGER DEFAULT 0,
      last_played_at TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_music_track_state_favorite ON music_track_state(favorite, updated_at);
    CREATE INDEX IF NOT EXISTS idx_music_track_state_played ON music_track_state(last_played_at);
    CREATE TABLE IF NOT EXISTS music_playlists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS music_playlist_creation_receipts (
      owner TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      playlist_id TEXT NOT NULL,
      import_summary_json TEXT,
      PRIMARY KEY (owner, idempotency_key)
    );
    CREATE TABLE IF NOT EXISTS music_playlist_items (
      playlist_id TEXT NOT NULL,
      track_id TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      added_at TEXT NOT NULL,
      PRIMARY KEY (playlist_id, track_id)
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS music_search USING fts5(
      track_id UNINDEXED,
      title,
      artist,
      album,
      lyrics,
      tokenize='trigram'
    );
    ${SHORT_SEARCH_TABLE};
    CREATE VIRTUAL TABLE IF NOT EXISTS music_search_short_vocab USING fts5vocab(
      music_search_short,
      'row'
    );
    ${PHONETIC_SEARCH_TABLE};
    CREATE VIRTUAL TABLE IF NOT EXISTS music_search_phonetic_vocab USING fts5vocab(
      music_search_phonetic,
      'row'
    );
  `);
  ensureColumn(db, "music_tracks", "genre", "TEXT");
  ensureColumn(db, "music_tracks", "language", "TEXT NOT NULL DEFAULT '其他'");
  ensureColumn(db, "music_artists", "language", "TEXT NOT NULL DEFAULT '其他'");
  ensureColumn(db, "music_track_state", "rating", "INTEGER DEFAULT 0");
  ensureColumn(db, "music_playlist_creation_receipts", "import_summary_json", "TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_genre ON music_tracks(genre);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_language ON music_tracks(language, artist_id, album_id);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_artists_language ON music_artists(language, track_count DESC, name);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_album_sort ON music_tracks(status, album_title COLLATE NOCASE, disc_no, track_no, title COLLATE NOCASE);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_language_album_sort ON music_tracks(language, status, album_title COLLATE NOCASE, disc_no, track_no, title COLLATE NOCASE);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_artist_sort ON music_tracks(status, display_artist COLLATE NOCASE, album_title COLLATE NOCASE, track_no, title COLLATE NOCASE);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_tracks_title_sort ON music_tracks(status, title COLLATE NOCASE, display_artist COLLATE NOCASE);");
  const durationSortColumns = new Set(db.prepare("PRAGMA main.table_info(music_tracks)").all().map(column => String(column.name).toLowerCase()));
  if (["status", "duration_ms", "title", "id"].every(column => durationSortColumns.has(column))) {
    db.exec("CREATE INDEX IF NOT EXISTS main.idx_music_tracks_duration_sort ON music_tracks(status, duration_ms DESC, title COLLATE NOCASE ASC, id COLLATE BINARY ASC);");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_albums_track_count ON music_albums(track_count DESC, title COLLATE NOCASE);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_artists_track_count ON music_artists(track_count DESC, name COLLATE NOCASE);");
  db.exec("CREATE INDEX IF NOT EXISTS idx_music_track_state_rating ON music_track_state(rating, updated_at);");
  backfillMissingTrackGenres(db);
  backfillMusicLanguages(db);
  ensureMusicShortSearchIndex(db);
  ensureMusicPhoneticSearchIndex(db);
}

export function configureMusicDatabase(db, options = {}) {
  const busyTimeoutMs = clampBusyTimeout(options.busyTimeoutMs);
  db.exec(`
    PRAGMA busy_timeout = ${busyTimeoutMs};
    PRAGMA journal_mode = WAL;
  `);
}

function clampBusyTimeout(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 5000;
  return Math.min(120_000, Math.max(0, Math.trunc(number)));
}


export function ensureMusicPhoneticSearchIndex(db) {
  const trackCount = Number(db.prepare("SELECT COUNT(*) AS count FROM music_tracks WHERE status = 'ok'").get()?.count || 0);
  const indexedCount = musicSearchRowCount(db, "music_search_phonetic", PHONETIC_SEARCH_TABLE);
  const version = String(db.prepare("SELECT value FROM music_meta WHERE key = 'music_phonetic_index_version'").get()?.value || "");
  if (trackCount === indexedCount && version === MUSIC_PHONETIC_INDEX_VERSION) return;
  const rows = db
    .prepare("SELECT id, artist_id, album_id, title, display_artist, album_title, file_name FROM music_tracks WHERE status = 'ok'")
    .all();
  const insert = db.prepare(`
    INSERT INTO music_search_phonetic (track_id, artist_id, album_id, title, artist, album, file_name)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const documentCache = new Map();
  db.exec("SAVEPOINT rebuild_music_search_phonetic");
  try {
    db.prepare("DELETE FROM music_search_phonetic").run();
    for (const row of rows) insertMusicPhoneticSearchRow(insert, row, documentCache);
    db.prepare("INSERT OR REPLACE INTO music_meta (key, value) VALUES ('music_phonetic_index_version', ?)").run(MUSIC_PHONETIC_INDEX_VERSION);
    db.exec("RELEASE SAVEPOINT rebuild_music_search_phonetic");
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT rebuild_music_search_phonetic");
    db.exec("RELEASE SAVEPOINT rebuild_music_search_phonetic");
    throw error;
  }
}


export function ensureColumn(db, tableName, columnName, definition) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (columns.some((column) => column.name === columnName)) return;
  db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition};`);
}


export function ensureMusicShortSearchIndex(db) {
  const trackCount = Number(db.prepare("SELECT COUNT(*) AS count FROM music_tracks WHERE status = 'ok'").get()?.count || 0);
  const indexedCount = musicSearchRowCount(db, "music_search_short", SHORT_SEARCH_TABLE);
  if (trackCount === indexedCount) return;
  const rows = db
    .prepare("SELECT id, title, display_artist, album_title, genre, file_name FROM music_tracks WHERE status = 'ok'")
    .all();
  const insert = db.prepare(`
    INSERT INTO music_search_short (track_id, title, artist, album, genre, file_name)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  db.exec("SAVEPOINT rebuild_music_search_short");
  try {
    db.prepare("DELETE FROM music_search_short").run();
    for (const row of rows) insertMusicShortSearchRow(insert, row);
    db.exec("RELEASE SAVEPOINT rebuild_music_search_short");
  } catch (error) {
    db.exec("ROLLBACK TO SAVEPOINT rebuild_music_search_short");
    db.exec("RELEASE SAVEPOINT rebuild_music_search_short");
    throw error;
  }
}

function musicSearchRowCount(db, table, declaration) {
  const original = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`);
  // With the default internal content table, FTS5 walks these same rows.
  // Check the definition and count them in a single statement's snapshot.
  let count;
  try {
    count = db.prepare(`SELECT CASE WHEN
      (SELECT sql FROM main.sqlite_schema WHERE type = 'table' AND name = ?) = ?
      AND NOT EXISTS(SELECT 1 FROM temp.sqlite_schema WHERE name = ? COLLATE NOCASE)
      THEN (SELECT COUNT(*) FROM main.${table}_content) END AS count`)
      .get(table, declaration.replace("IF NOT EXISTS ", ""), table)?.count;
  } catch {}
  return Number(count ?? original.get()?.count ?? 0);
}
