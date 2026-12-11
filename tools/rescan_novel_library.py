#!/usr/bin/env python3
"""Scan local TXT novels into FanHao's standalone novel SQLite database."""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import re
import sqlite3
import sys
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from novel_text_formatter import format_novel_text, is_chapter_title, read_text_file
from novel_chapter_identity import migrate_chapter_schema, prepare_chapter_replacement, finish_chapter_replacement


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "novels.sqlite"
DEFAULT_ROOTS = [
    Path(r"C:\Users\17917\OneDrive\小说\情色"),
    Path(r"C:\Users\17917\OneDrive\小说\小说"),
]
MAX_CHAPTER_CHARS = 12000
LIBRARY_ID_PATTERN = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
AUTHOR_INDEX_NAME = "idx_novel_books_author_updated"
AUTHOR_INDEX_SQL = """CREATE INDEX IF NOT EXISTS main.idx_novel_books_author_updated
  ON novel_books(TRIM(COALESCE(author, '')), updated_at ASC, title COLLATE NOCASE DESC)
  WHERE status = 'ok' AND author COLLATE BINARY <> ''"""
# Match the Node initializer's original v5 declarations and index set. Custom
# schemas remain readable without installing an index that changes their plan.
AUTHOR_INDEX_TABLES = {
    "novel_books": """CREATE TABLE novel_books (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, category TEXT,
        source_root TEXT NOT NULL, source_path TEXT NOT NULL UNIQUE,
        relative_path TEXT NOT NULL, file_name TEXT NOT NULL, size_bytes INTEGER,
        mtime_ms INTEGER, encoding TEXT, char_count INTEGER, chapter_count INTEGER,
        first_chapter_id TEXT, latest_chapter_id TEXT, latest_chapter_title TEXT,
        summary TEXT, tags_json TEXT, status TEXT NOT NULL DEFAULT 'ok', error TEXT,
        updated_at TEXT NOT NULL, catalog_revision TEXT,
        legacy_write_allowed INTEGER NOT NULL DEFAULT 1)""",
    "novel_reading_state": """CREATE TABLE novel_reading_state (
        book_id TEXT PRIMARY KEY, chapter_id TEXT, chapter_index INTEGER,
        scroll_ratio REAL DEFAULT 0, updated_at TEXT NOT NULL, catalog_revision TEXT,
        status TEXT NOT NULL DEFAULT 'unresolved', reason TEXT NOT NULL DEFAULT 'legacy_unverified',
        anchor_json TEXT, candidate_json TEXT)""",
}
AUTHOR_INDEX_ORIGINAL_INDEXES = {
    "idx_novel_books_title": "CREATE INDEX idx_novel_books_title ON novel_books(title)",
    "idx_novel_books_author": "CREATE INDEX idx_novel_books_author ON novel_books(author)",
    "idx_novel_books_category": "CREATE INDEX idx_novel_books_category ON novel_books(category)",
    "idx_novel_books_updated": "CREATE INDEX idx_novel_books_updated ON novel_books(updated_at)",
    "sqlite_autoindex_novel_books_1": None,
    "sqlite_autoindex_novel_books_2": None,
    "sqlite_autoindex_novel_reading_state_1": None,
}


def _compact_schema_sql(sql):
    if not isinstance(sql, str):
        return sql
    # Keep identifier/keyword boundaries as well as complete quoted tokens.
    return re.findall(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|<>|!=|<=|>=|==|\|\||[^\s]", sql)


def _install_author_index(conn: sqlite3.Connection) -> None:
    objects = conn.execute("""
        SELECT 'main' AS schema_name, type, name, tbl_name, sql FROM main.sqlite_schema
        WHERE tbl_name COLLATE NOCASE IN ('novel_books', 'novel_reading_state')
          OR name = 'idx_novel_books_author_updated' COLLATE NOCASE
        UNION ALL
        SELECT 'temp' AS schema_name, type, name, tbl_name, sql FROM temp.sqlite_schema
        WHERE name COLLATE NOCASE IN ('novel_books', 'novel_reading_state')
    """).fetchall()
    found = set()
    own_index = False
    for schema_name, object_type, name, table_name, sql in objects:
        if schema_name != "main" or name in found:
            return
        found.add(name)
        if name in AUTHOR_INDEX_TABLES:
            if object_type != "table" or table_name != name or _compact_schema_sql(sql) != _compact_schema_sql(AUTHOR_INDEX_TABLES[name]):
                return
        elif name in AUTHOR_INDEX_ORIGINAL_INDEXES:
            expected_table = "novel_reading_state" if name == "sqlite_autoindex_novel_reading_state_1" else "novel_books"
            if object_type != "index" or table_name != expected_table or _compact_schema_sql(sql) != _compact_schema_sql(AUTHOR_INDEX_ORIGINAL_INDEXES[name]):
                return
        elif name == AUTHOR_INDEX_NAME:
            expected = AUTHOR_INDEX_SQL.replace("IF NOT EXISTS main.", "")
            if object_type != "index" or table_name != "novel_books" or _compact_schema_sql(sql) != _compact_schema_sql(expected):
                return
            own_index = True
        else:
            return
    if len(found) == len(AUTHOR_INDEX_TABLES) + len(AUTHOR_INDEX_ORIGINAL_INDEXES) + int(own_index):
        conn.execute(AUTHOR_INDEX_SQL)


@dataclass
class Chapter:
    index: int
    title: str
    content: str


@dataclass
class BookRecord:
    id: str
    title: str
    author: str
    category: str
    source_root: str
    source_path: str
    relative_path: str
    file_name: str
    size_bytes: int
    mtime_ms: int
    encoding: str
    char_count: int
    chapter_count: int
    first_chapter_id: str
    latest_chapter_id: str
    latest_chapter_title: str
    summary: str
    tags_json: str
    status: str
    error: str
    updated_at: str
    chapters: list[Chapter]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Import local TXT novels into data/novels.sqlite.")
    parser.add_argument("--root", action="append", dest="roots", help="TXT novel directory. Can be repeated.")
    parser.add_argument("--file", help="Reimport one TXT file without rebuilding the whole library.")
    parser.add_argument("--source-root", help="Source root for --file; defaults to the file's parent directory.")
    parser.add_argument("--book-id", help="Expected stable book ID for --file.")
    parser.add_argument("--export-only", help="Export one parsed BookRecord as UTF-8 JSON without opening a database.")
    parser.add_argument("--export-max-bytes", type=int, default=0, help="Optional UTF-8 byte budget for --export-only; 0 means unlimited.")
    parser.add_argument("--db", default=str(DEFAULT_DB_PATH), help="Target SQLite database path.")
    parser.add_argument("--limit", type=int, default=0, help="Maximum TXT files to scan. 0 means all.")
    parser.add_argument("--dry-run", action="store_true", help="Parse and summarize without writing the database.")
    return parser.parse_args()


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def stable_id(source_path: Path) -> str:
    text = str(source_path.resolve()).replace("\\", "/").lower()
    return hashlib.sha1(text.encode("utf-8", errors="ignore")).hexdigest()[:20]


def iter_txt_files(
    roots: Iterable[Path], limit: int = 0, *, complete_roots: list[Path] | None = None
) -> list[tuple[Path, Path]]:
    files: list[tuple[Path, Path]] = []
    for root in roots:
        if not root.is_dir():
            print(f"[warn] root unavailable; existing books retained: {root}", file=sys.stderr)
            continue
        errors: list[OSError] = []
        # Unlike rglob, walk's error callback makes an incomplete enumeration
        # explicit. An inaccessible subtree must never imply deleted books.
        for directory, _subdirectories, names in os.walk(root, onerror=errors.append):
            for name in names:
                path = Path(directory) / name
                if path.suffix.lower() != ".txt":
                    continue
                try:
                    if path.is_file():
                        files.append((root, path))
                    else:
                        errors.append(OSError(f"TXT file unavailable: {path}"))
                except OSError as error:
                    errors.append(error)
        if errors:
            print(f"[warn] incomplete root; existing books retained: {root}", file=sys.stderr)
        elif limit <= 0 and complete_roots is not None:
            complete_roots.append(root.resolve())
    files.sort(key=lambda item: str(item[1]).lower())
    return files[:limit] if limit and limit > 0 else files


def clean_title(stem: str) -> str:
    title = re.sub(r"\s*[，,、]?\s*作者\s*[:：]\s*.+$", "", stem, flags=re.I)
    title = re.sub(r"[_\-\s]*(?:fixed|format|formatted|utf8|utf-8|精校|校对版|完结|全本)\s*$", "", title, flags=re.I)
    quoted = re.match(r"^《([^》]+)》", title)
    if quoted:
        title = quoted.group(1)
    title = re.sub(r"^[\[\(【（].{1,16}[\]\)】）]\s*", "", title)
    title = re.sub(r"\s*[\(（【\[].{0,24}(?:精校|校对|全本|完结).{0,12}[\)）】\]]\s*$", "", title, flags=re.I)
    return html.unescape(title.strip(" -_　") or stem)


def detect_author(text: str, file_stem: str, folder_author: str = "") -> str:
    for line in text.splitlines()[:120]:
        value = line.strip()
        match = re.match(r"^(?:作者|原作者|Author|writer)\s*[:：]\s*(.+)$", value, flags=re.I)
        if match:
            author = match.group(1).strip()
            if author and len(author) <= 80:
                return html.unescape(author)
    match = re.search(r"(?:作者|by)[:：\s]+([^_\-【】\[\]\(\)（）]{1,40})", file_stem, flags=re.I)
    if match:
        return html.unescape(match.group(1).strip())
    return normalize_author_name(folder_author)


def normalize_author_name(value: str) -> str:
    author = html.unescape(str(value or "").strip())
    author = re.sub(r"\s*作品(?:集)?$", "", author)
    return author[:80]


def author_folder_for(root: Path, source_path: Path) -> str:
    if root.name != "小说":
        return ""
    try:
        relative = source_path.relative_to(root)
    except ValueError:
        return ""
    return relative.parts[0] if len(relative.parts) > 1 else ""


def category_for(root: Path, source_path: Path) -> str:
    if root.name == "小说":
        return "小说"
    try:
        relative = source_path.relative_to(root)
    except ValueError:
        return root.name or "全部"
    if len(relative.parts) > 1:
        return relative.parts[0]
    return root.name or "全部"


def paragraphs_from_text(text: str) -> list[str]:
    return [part.strip() for part in re.split(r"\n\s*\n+", text) if part.strip()]


def summarize_text(text: str) -> str:
    parts = []
    for paragraph in paragraphs_from_text(text):
        if is_chapter_title(paragraph):
            continue
        if re.match(r"^(?:作者|书名|标题|来源|网址|链接)\s*[:：]", paragraph, flags=re.I):
            continue
        if re.search(r"(?:本作品来自互联网|内容版权归作者所有|更多好书|推广链接|https?://)", paragraph, flags=re.I):
            continue
        parts.append(paragraph)
        if sum(len(item) for item in parts) >= 260:
            break
    return html.unescape(re.sub(r"\s+", " ", "".join(parts)).strip())[:280]


def chunk_plain_text(text: str) -> list[Chapter]:
    paragraphs = paragraphs_from_text(text)
    chapters: list[Chapter] = []
    current: list[str] = []
    current_len = 0
    for paragraph in paragraphs:
        if current and current_len + len(paragraph) > MAX_CHAPTER_CHARS:
            index = len(chapters) + 1
            chapters.append(Chapter(index=index, title=f"正文 {index}", content="\n\n".join(current)))
            current = []
            current_len = 0
        current.append(paragraph)
        current_len += len(paragraph)
    if current:
        index = len(chapters) + 1
        title = "正文" if not chapters else f"正文 {index}"
        chapters.append(Chapter(index=index, title=title, content="\n\n".join(current)))
    return chapters


def split_chapters(text: str) -> list[Chapter]:
    paragraphs = paragraphs_from_text(text)
    chapters: list[Chapter] = []
    current_title = ""
    current_lines: list[str] = []

    def flush() -> None:
        nonlocal current_title, current_lines
        if not current_title and not current_lines:
            return
        if not current_title:
            return
        content = "\n\n".join(line for line in current_lines if line.strip()).strip()
        if not content:
            content = current_title
        chapters.append(Chapter(index=len(chapters) + 1, title=current_title.strip(), content=content))
        current_title = ""
        current_lines = []

    for paragraph in paragraphs:
        if is_chapter_title(paragraph):
            flush()
            current_title = html.unescape(paragraph.strip())
            current_lines = []
            continue
        if current_title:
            current_lines.append(paragraph)

    flush()
    if chapters:
        return chapters
    return chunk_plain_text(text)


def build_book(root: Path, source_path: Path) -> BookRecord:
    stat = source_path.stat()
    source_path = source_path.resolve()
    root = root.resolve()
    book_id = stable_id(source_path)
    updated_at = now_iso()
    try:
        raw_text, encoding = read_text_file(source_path)
        formatted, _stats = format_novel_text(raw_text, indent=False, clean_junk=True)
        formatted = formatted.strip()
        chapters = split_chapters(formatted)
        if not chapters:
            raise ValueError("TXT 解析后没有有效章节")
        title = clean_title(source_path.stem)
        author = detect_author(raw_text, source_path.stem, author_folder_for(root, source_path))
        category = category_for(root, source_path)
        summary = summarize_text("\n\n".join(chapter.content for chapter in chapters[:2]) or formatted)
        first_id = f"{book_id}-{chapters[0].index:05d}"
        latest_id = f"{book_id}-{chapters[-1].index:05d}"
        latest_title = chapters[-1].title
        tags = [item for item in [category, root.name] if item]
        return BookRecord(
            id=book_id,
            title=title,
            author=author,
            category=category,
            source_root=str(root),
            source_path=str(source_path),
            relative_path=str(source_path.relative_to(root)),
            file_name=source_path.name,
            size_bytes=stat.st_size,
            mtime_ms=int(stat.st_mtime * 1000),
            encoding=encoding,
            char_count=len(formatted),
            chapter_count=len(chapters),
            first_chapter_id=first_id,
            latest_chapter_id=latest_id,
            latest_chapter_title=latest_title,
            summary=summary,
            tags_json=json.dumps(tags, ensure_ascii=False),
            status="ok",
            error="",
            updated_at=updated_at,
            chapters=chapters,
        )
    except Exception as error:  # noqa: BLE001 - keep bad files visible in the library scan.
        category = category_for(root, source_path)
        return BookRecord(
            id=book_id,
            title=clean_title(source_path.stem),
            author="",
            category=category,
            source_root=str(root),
            source_path=str(source_path),
            relative_path=str(source_path.relative_to(root)),
            file_name=source_path.name,
            size_bytes=stat.st_size,
            mtime_ms=int(stat.st_mtime * 1000),
            encoding="",
            char_count=0,
            chapter_count=0,
            first_chapter_id="",
            latest_chapter_id="",
            latest_chapter_title="",
            summary="",
            tags_json=json.dumps([category], ensure_ascii=False),
            status="error",
            error=str(error)[:1000],
            updated_at=updated_at,
            chapters=[],
        )


def ensure_schema(conn: sqlite3.Connection) -> None:
    try:
        _ensure_schema(conn)
    except Exception:
        conn.rollback()
        raise


def _validate_library_metadata(conn: sqlite3.Connection):
    # Refuse an unknown or corrupt identity before DDL or source replacement.
    identity = None
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'novel_meta'").fetchone():
        version = conn.execute("SELECT value FROM novel_meta WHERE key = 'schema_version'").fetchone()
        if version:
            try:
                parsed_version = int(version[0])
            except (TypeError, ValueError) as error:
                raise ValueError("小说库版本标记无效，未修改原库") from error
            if parsed_version < 0:
                raise ValueError("小说库版本标记无效，未修改原库")
            if parsed_version > 6:
                raise ValueError("小说库来自更新版本，当前程序不能修改")
        identity = conn.execute("SELECT value FROM novel_meta WHERE key = 'library_id'").fetchone()
        if identity and (not isinstance(identity[0], str) or not LIBRARY_ID_PATTERN.fullmatch(identity[0])):
            raise ValueError("小说库来源身份无效，未重新分配身份或修改原库")
    return identity


def _ensure_schema(conn: sqlite3.Connection) -> None:
    identity = _validate_library_metadata(conn)
    version = conn.execute("SELECT value FROM novel_meta WHERE key = 'schema_version'").fetchone() if identity else None
    if version and int(version[0] or 0) == 6:
        return
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("BEGIN IMMEDIATE")
    identity = _validate_library_metadata(conn)
    if identity:
        version = conn.execute("SELECT value FROM novel_meta WHERE key = 'schema_version'").fetchone()
        if version and int(version[0] or 0) >= 5:
            # v5 already has its chapter identities. Do not rerun historical
            # DDL on custom v5 tables merely to add an optional query index.
            if int(version[0] or 0) < 6:
                _install_author_index(conn)
                conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('schema_version', '6')")
            conn.commit()
            return
    # Fixed internal DDL only; executescript would implicitly commit this lock.
    schema = """
        CREATE TABLE IF NOT EXISTS novel_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS novel_books (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          author TEXT,
          category TEXT,
          source_root TEXT NOT NULL,
          source_path TEXT NOT NULL UNIQUE,
          relative_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          size_bytes INTEGER,
          mtime_ms INTEGER,
          encoding TEXT,
          char_count INTEGER,
          chapter_count INTEGER,
          first_chapter_id TEXT,
          latest_chapter_id TEXT,
          latest_chapter_title TEXT,
          summary TEXT,
          tags_json TEXT,
          status TEXT NOT NULL DEFAULT 'ok',
          error TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_novel_books_title ON novel_books(title);
        CREATE INDEX IF NOT EXISTS idx_novel_books_author ON novel_books(author);
        CREATE INDEX IF NOT EXISTS idx_novel_books_category ON novel_books(category);
        CREATE INDEX IF NOT EXISTS idx_novel_books_updated ON novel_books(updated_at);
        CREATE TABLE IF NOT EXISTS novel_chapters (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          chapter_index INTEGER NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          char_count INTEGER NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(book_id, chapter_index)
        );
        CREATE INDEX IF NOT EXISTS idx_novel_chapters_book ON novel_chapters(book_id, chapter_index);
        CREATE TABLE IF NOT EXISTS novel_reading_state (
          book_id TEXT PRIMARY KEY,
          chapter_id TEXT,
          chapter_index INTEGER,
          scroll_ratio REAL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS novel_book_overrides (
          book_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          author TEXT,
          category TEXT,
          summary TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS novel_book_deletions (
          book_id TEXT PRIMARY KEY,
          source_path TEXT,
          title TEXT,
          deleted_at TEXT NOT NULL
        );
        """
    for statement in schema.split(";"):
        if statement.strip():
            conn.execute(statement)
    schema_version = conn.execute("SELECT value FROM novel_meta WHERE key = 'schema_version'").fetchone()
    if not schema_version or int(schema_version[0] or 0) < 2:
        conn.execute("DROP TABLE IF EXISTS novel_search")
    if not schema_version or int(schema_version[0] or 0) < 5:
        migrate_chapter_schema(conn)
    if not identity:
        conn.execute("INSERT INTO novel_meta (key, value) VALUES ('library_id', ?) ON CONFLICT(key) DO NOTHING", (str(uuid.uuid4()),))
    identity = conn.execute("SELECT value FROM novel_meta WHERE key = 'library_id'").fetchone()
    if not identity or not isinstance(identity[0], str) or not LIBRARY_ID_PATTERN.fullmatch(identity[0]):
        raise ValueError("小说库缺少有效的持久来源身份")
    _install_author_index(conn)
    if not schema_version or int(schema_version[0] or 0) < 6:
        conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('schema_version', '6')")
    # The callers start their own replacement transaction immediately below.
    # Commit this one-time durable initialization independently of that import.
    conn.commit()


def write_records(
    db_path: Path, roots: list[Path], records: Iterable[BookRecord], *, complete_roots: Iterable[Path] = ()
) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        ensure_schema(conn)
        print("[db] schema ready", flush=True)
        conn.execute("BEGIN IMMEDIATE")
        requested_roots = {root.resolve() for root in roots}
        cleanup_roots = [root.resolve() for root in complete_roots if root.is_dir() and root.resolve() in requested_roots]
        # Only an explicitly completed filesystem scan can retire missing files.
        # Uploads and collected books belong to their own source lifecycle.
        existing_ids = set()
        for book_id, source_path in conn.execute("SELECT id, source_path FROM novel_books"):
            local_path = Path(source_path)
            if local_path.is_absolute() and any(local_path.resolve().is_relative_to(root) for root in cleanup_roots):
                existing_ids.add(book_id)
        seen = set()
        insert_book = conn.cursor()
        insert_chapter = conn.cursor()
        for book in records:
            if book.id in seen:
                raise sqlite3.IntegrityError("UNIQUE constraint failed: novel_books.id")
            seen.add(book.id)
            if book.status != "ok" and conn.execute(
                """
                SELECT 1 FROM novel_books AS existing
                WHERE existing.id = ? AND existing.status = 'ok'
                  AND EXISTS (SELECT 1 FROM novel_chapters WHERE book_id = existing.id)
                """,
                (book.id,),
            ).fetchone():
                print(f"[warn] existing book retained: {book.source_path}: {book.error}", file=sys.stderr)
                continue
            replacement = prepare_chapter_replacement(conn, book.id, [dict(index=c.index, title=c.title, content=c.content) for c in book.chapters])
            conn.execute("DELETE FROM novel_chapters WHERE book_id = ?", (book.id,))
            conn.execute("DELETE FROM novel_books WHERE id = ?", (book.id,))
            insert_book.execute(
                """
                INSERT INTO novel_books (
                  id, title, author, category, source_root, source_path, relative_path, file_name,
                  size_bytes, mtime_ms, encoding, char_count, chapter_count, first_chapter_id,
                  latest_chapter_id, latest_chapter_title, summary, tags_json, status, error, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    book.id,
                    book.title,
                    book.author,
                    book.category,
                    book.source_root,
                    book.source_path,
                    book.relative_path,
                    book.file_name,
                    book.size_bytes,
                    book.mtime_ms,
                    book.encoding,
                    book.char_count,
                    book.chapter_count,
                    replacement["chapters"][0]["id"] if replacement["chapters"] else "",
                    replacement["chapters"][-1]["id"] if replacement["chapters"] else "",
                    book.latest_chapter_title,
                    book.summary,
                    book.tags_json,
                    book.status,
                    book.error,
                    book.updated_at,
                ),
            )
            chapter_rows = []
            for chapter in replacement["chapters"]:
                chapter_rows.append((chapter["id"], book.id, chapter["index"], chapter["title"], chapter["content"], len(chapter["content"]), book.updated_at))
            insert_chapter.executemany(
                """
                INSERT INTO novel_chapters (id, book_id, chapter_index, title, content, char_count, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                chapter_rows,
            )
            finish_chapter_replacement(conn, book.id, replacement)
        for missing_id in existing_ids - seen:
            conn.execute("DELETE FROM novel_chapters WHERE book_id = ?", (missing_id,))
            conn.execute("DELETE FROM novel_books WHERE id = ?", (missing_id,))
            # Keep the old reading anchor, but never present an absent snapshot as resolved.
            conn.execute("UPDATE novel_reading_state SET status = 'unresolved', reason = 'book_missing', candidate_json = NULL WHERE book_id = ?", (missing_id,))
        # A saved correction can precede or follow parsing. The two writers may
        # also store different UTC offsets, so compare the represented times.
        conn.execute(
            """
            UPDATE novel_books
            SET
              title = (SELECT title FROM novel_book_overrides WHERE book_id = novel_books.id),
              author = (SELECT author FROM novel_book_overrides WHERE book_id = novel_books.id),
              category = (SELECT category FROM novel_book_overrides WHERE book_id = novel_books.id),
              summary = (SELECT summary FROM novel_book_overrides WHERE book_id = novel_books.id),
              updated_at = CASE
                WHEN julianday((SELECT updated_at FROM novel_book_overrides WHERE book_id = novel_books.id))
                     > COALESCE(julianday(novel_books.updated_at), -1)
                THEN (SELECT updated_at FROM novel_book_overrides WHERE book_id = novel_books.id)
                ELSE novel_books.updated_at
              END
            WHERE EXISTS (SELECT 1 FROM novel_book_overrides WHERE book_id = novel_books.id)
            """
        )
        conn.execute("DELETE FROM novel_chapters WHERE book_id IN (SELECT book_id FROM novel_book_deletions)")
        conn.execute("DELETE FROM novel_reading_state WHERE book_id IN (SELECT book_id FROM novel_book_deletions)")
        conn.execute("DELETE FROM novel_book_overrides WHERE book_id IN (SELECT book_id FROM novel_book_deletions)")
        conn.execute("DELETE FROM novel_books WHERE id IN (SELECT book_id FROM novel_book_deletions)")
        conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('scanned_at', ?)", (now_iso(),))
        conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('roots_json', ?)", (json.dumps([str(root.resolve()) for root in roots], ensure_ascii=False),))
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.execute("PRAGMA optimize")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def write_record(db_path: Path, book: BookRecord) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        ensure_schema(conn)
        conn.execute("BEGIN IMMEDIATE")
        replacement = prepare_chapter_replacement(conn, book.id, [dict(index=c.index, title=c.title, content=c.content) for c in book.chapters])
        conn.execute("DELETE FROM novel_chapters WHERE book_id = ?", (book.id,))
        conn.execute("DELETE FROM novel_book_deletions WHERE book_id = ?", (book.id,))
        conn.execute(
            """
            INSERT INTO novel_books (
              id, title, author, category, source_root, source_path, relative_path, file_name,
              size_bytes, mtime_ms, encoding, char_count, chapter_count, first_chapter_id,
              latest_chapter_id, latest_chapter_title, summary, tags_json, status, error, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              title = excluded.title,
              author = excluded.author,
              category = excluded.category,
              source_root = excluded.source_root,
              source_path = excluded.source_path,
              relative_path = excluded.relative_path,
              file_name = excluded.file_name,
              size_bytes = excluded.size_bytes,
              mtime_ms = excluded.mtime_ms,
              encoding = excluded.encoding,
              char_count = excluded.char_count,
              chapter_count = excluded.chapter_count,
              first_chapter_id = excluded.first_chapter_id,
              latest_chapter_id = excluded.latest_chapter_id,
              latest_chapter_title = excluded.latest_chapter_title,
              summary = excluded.summary,
              tags_json = excluded.tags_json,
              status = excluded.status,
              error = excluded.error,
              updated_at = excluded.updated_at
            """,
            (
                book.id,
                book.title,
                book.author,
                book.category,
                book.source_root,
                book.source_path,
                book.relative_path,
                book.file_name,
                book.size_bytes,
                book.mtime_ms,
                book.encoding,
                book.char_count,
                book.chapter_count,
                replacement["chapters"][0]["id"] if replacement["chapters"] else "",
                replacement["chapters"][-1]["id"] if replacement["chapters"] else "",
                book.latest_chapter_title,
                book.summary,
                book.tags_json,
                book.status,
                book.error,
                book.updated_at,
            ),
        )
        conn.executemany(
            """
            INSERT INTO novel_chapters (id, book_id, chapter_index, title, content, char_count, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    chapter["id"],
                    book.id,
                    chapter["index"],
                    chapter["title"],
                    chapter["content"],
                    len(chapter["content"]),
                    book.updated_at,
                )
                for chapter in replacement["chapters"]
            ],
        )
        override = conn.execute(
            "SELECT title, author, category, summary FROM novel_book_overrides WHERE book_id = ?",
            (book.id,),
        ).fetchone()
        if override:
            conn.execute(
                "UPDATE novel_books SET title = ?, author = ?, category = ?, summary = ? WHERE id = ?",
                (override[0] or book.title, override[1] or "", override[2] or book.category, override[3] or "", book.id),
            )
        finish_chapter_replacement(conn, book.id, replacement)
        conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('scanned_at', ?)", (book.updated_at,))
        conn.execute("INSERT OR REPLACE INTO novel_meta (key, value) VALUES ('last_reimported_at', ?)", (book.updated_at,))
        conn.commit()
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        conn.execute("PRAGMA optimize")
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def main() -> int:
    args = parse_args()
    if args.file:
        source_path = Path(args.file).resolve()
        source_root = Path(args.source_root).resolve() if args.source_root else source_path.parent
        try:
            source_path.relative_to(source_root)
        except ValueError as error:
            raise SystemExit(f"--file must stay inside --source-root: {source_path}") from error
        record = build_book(source_root, source_path)
        if record.status != "ok" or not record.chapters:
            raise SystemExit(record.error or "TXT 解析后没有有效章节")
        if args.book_id and record.id != str(args.book_id).strip():
            raise SystemExit(f"stable book ID changed: expected {args.book_id}, got {record.id}")
        if args.export_only:
            destination = Path(args.export_only)
            encoder = json.JSONEncoder(ensure_ascii=False)
            payload = {"formatVersion": 1, "bookRecord": asdict(record)}
            exported_bytes = 0
            with destination.open("w", encoding="utf-8", newline="\n") as output:
                for chunk in encoder.iterencode(payload):
                    exported_bytes += len(chunk.encode("utf-8"))
                    if args.export_max_bytes > 0 and exported_bytes > args.export_max_bytes:
                        print("NOVEL_REIMPORT_EXPORT_TOO_LARGE", file=sys.stderr)
                        return 75
                    output.write(chunk)
            print(json.dumps({"ok": True, "exported": True}, ensure_ascii=True))
            return 0
        if not args.dry_run:
            write_record(Path(args.db), record)
        print(
            json.dumps(
                {
                    "ok": True,
                    "dryRun": bool(args.dry_run),
                    "db": str(Path(args.db)),
                    "bookId": record.id,
                    "title": record.title,
                    "chapters": record.chapter_count,
                    "chars": record.char_count,
                    "bytes": record.size_bytes,
                    "encoding": record.encoding,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    if args.export_only:
        raise SystemExit("--export-only requires --file")
    roots = [Path(item) for item in (args.roots or [str(root) for root in DEFAULT_ROOTS])]
    complete_roots: list[Path] = []
    files = iter_txt_files(roots, args.limit, complete_roots=complete_roots)
    counters = {"books": 0, "parsed": 0, "errors": 0, "chapters": 0, "chars": 0, "bytes": 0}

    def scan_records() -> Iterable[BookRecord]:
        for index, (root, path) in enumerate(files, start=1):
            if index == 1 or index % 25 == 0:
                print(f"[parse] {index}/{len(files)} {path.name}", flush=True)
            record = build_book(root, path)
            counters["books"] += 1
            counters["parsed" if record.status == "ok" else "errors"] += 1
            counters["chapters"] += record.chapter_count if record.status == "ok" else 0
            counters["chars"] += record.char_count if record.status == "ok" else 0
            counters["bytes"] += record.size_bytes
            if index % 25 == 0 or index == len(files):
                print(f"[scan] {index}/{len(files)}", flush=True)
            yield record

    records = scan_records()
    if args.dry_run:
        for _record in records:
            pass
    else:
        write_records(Path(args.db), roots, records, complete_roots=complete_roots)

    summary = {
        "ok": True,
        "dryRun": bool(args.dry_run),
        "db": str(Path(args.db)),
        "roots": [str(root) for root in roots],
        "files": len(files),
        **counters,
    }

    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
