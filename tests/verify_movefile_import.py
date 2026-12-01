import contextlib
import errno
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from import_movefile_plan import import_incoming
from core_image_store import attach_core_image_store
from full_scan_core_library import SingleVideoCleanupIndex, build_indexes, path_key, scan_all, scan_candidates, scan_person


class MoveImportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="fanhao-move-import-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        image_db = patch.dict(os.environ, FANHAO_CORE_IMAGE_DB=str(self.root / "images.sqlite"))
        image_db.start()
        self.addCleanup(image_db.stop)
        self.person = self.root / "Primary"
        self.person.mkdir()
        self.db = self.root / "catalog.sqlite"
        with self.connection() as conn:
            conn.executescript("""
                CREATE TABLE people(id INTEGER PRIMARY KEY,name TEXT,name_search TEXT,display_name TEXT,folder_path TEXT,movie_count INTEGER,status TEXT,error TEXT,source TEXT,created_at TEXT,updated_at TEXT,gender TEXT);
                CREATE TABLE person_aliases(id INTEGER PRIMARY KEY,person_id INTEGER,alias TEXT);
                CREATE TABLE person_library_locations(id INTEGER PRIMARY KEY,person_id INTEGER,path TEXT,path_key TEXT UNIQUE,source TEXT,created_at TEXT,updated_at TEXT);
                CREATE TABLE works(id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT,code_search TEXT,title TEXT,fields_json TEXT,status TEXT,error TEXT,source TEXT,created_at TEXT,updated_at TEXT);
                CREATE TABLE local_works(id INTEGER PRIMARY KEY AUTOINCREMENT,work_id INTEGER REFERENCES works(id),local_path TEXT,source_info_path TEXT,source_info_id TEXT,source_name TEXT,source_size INTEGER,source_mtime TEXT,detected_code TEXT,detected_code_search TEXT,matched_by TEXT,confidence REAL,created_at TEXT,updated_at TEXT);
                CREATE TABLE local_files(id INTEGER PRIMARY KEY AUTOINCREMENT,work_id INTEGER REFERENCES works(id),local_work_id INTEGER REFERENCES local_works(id),file_id TEXT UNIQUE,file_type TEXT,file_path TEXT,name TEXT,title TEXT,ext TEXT,relative_path TEXT,size INTEGER,modified_at TEXT,playable INTEGER,sort_order INTEGER,created_at TEXT,updated_at TEXT);
                CREATE TABLE work_people(work_id INTEGER REFERENCES works(id),person_id INTEGER REFERENCES people(id),role TEXT,sort_order INTEGER,source TEXT,created_at TEXT,updated_at TEXT,PRIMARY KEY(work_id,person_id,role));
                INSERT INTO people(id,name,display_name) VALUES(1,'Primary','Primary');
                INSERT INTO works(id,code,code_search,title) VALUES(1,'ABC-123','abc123','existing'),(2,'NEW-999','new999','catalog only');
                INSERT INTO work_people(work_id,person_id,role) VALUES(1,1,'actor'),(2,1,'actor');
            """)
            old = self.person / "ABC-123 old" / "original.mp4"
            old.parent.mkdir(); old.write_bytes(b"existing video")
            conn.execute("INSERT INTO local_works(id,work_id,local_path,detected_code_search) VALUES(11,1,?,'abc123')", (str(old.parent),))
            conn.execute("INSERT INTO local_files(id,work_id,local_work_id,file_id,file_type,file_path) VALUES(21,1,11,'keep-existing-id','video',?)", (str(old),))
        self.units = []
        for name in ("ABC-123 [合并保留-fixture]", "NEW-999 incoming"):
            target = self.person / name
            target.mkdir(); file = target / "video.mp4"; file.write_bytes(b"incoming video")
            self.units.append({"directory": True, "indexed": False, "target": str(target), "files": [{"target": str(file)}]})
        self.plan = {"dbPath": str(self.db), "tasks": [{"personId": 1, "target": str(self.person), "units": self.units}]}

    @contextlib.contextmanager
    def connection(self):
        with contextlib.closing(sqlite3.connect(self.db)) as conn:
            conn.row_factory = sqlite3.Row
            with conn:
                yield conn

    def test_existing_live_variant_and_ids_are_preserved(self):
        result = import_incoming(self.plan)
        with self.connection() as conn:
            self.assertEqual(conn.execute("SELECT file_id FROM local_files WHERE id=21").fetchone()[0], "keep-existing-id")
            self.assertEqual(conn.execute("SELECT local_path FROM local_works WHERE id=11").fetchone()[0], str(self.person / "ABC-123 old"))
        self.assertNotEqual(result["units"][0]["workId"], 1)
        self.assertEqual(result["units"][1]["workId"], 2, "reuse an unambiguous catalog-only work")

    def test_retry_keeps_every_row_id(self):
        import_incoming(self.plan)
        with self.connection() as conn:
            before = {table: [tuple(row) for row in conn.execute("SELECT * FROM " + table + " ORDER BY id")] for table in ("local_files", "local_works")}
        again = import_incoming(self.plan)
        self.assertTrue(all(unit["alreadyImported"] for unit in again["units"]))
        with self.connection() as conn:
            after = {table: [tuple(row) for row in conn.execute("SELECT * FROM " + table + " ORDER BY id")] for table in before}
        self.assertEqual(before, after)

    def test_changed_person_identity_rolls_back(self):
        self.plan["tasks"][0]["personId"] = 9
        with self.assertRaisesRegex(ValueError, "different person"):
            import_incoming(self.plan)
        with self.connection() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM local_works").fetchone()[0], 1)

    def test_catalog_candidates_count_local_variants_without_paths(self):
        with self.connection() as conn:
            conn.executemany(
                "INSERT INTO local_works(work_id,local_path) VALUES(1,?)",
                ((None,), ("",)),
            )
            conn.execute("INSERT INTO work_people(work_id,person_id,role) VALUES(1,1,'director')")
            candidates = build_indexes(conn)["work_by_person_code"]
            self.assertEqual([(row["work_id"], row["local_count"]) for row in candidates[1, "abc123"]], [(1, 3)])
            self.assertEqual([(row["work_id"], row["local_count"]) for row in candidates[1, "new999"]], [(2, 0)])

    def test_loose_videos_keep_only_exact_basename_supplements(self):
        for name in ("Beta.mkv", "Alpha.mp4", "Alpha.mkv", "Alpha.jpg", "Alpha.srt", "Alpha.ass", "alpha.json", "Beta.txt", "Other.nfo"):
            (self.person / name).write_bytes(b"fixture")

        works = [work for work in scan_person(self.person, [self.root]) if work.work_dir == self.person]
        self.assertEqual([work.title for work in works], ["Alpha.mkv", "Alpha.mp4", "Beta.mkv"])
        self.assertEqual([[file.name for file in work.files] for work in works], [
            ["Alpha.mkv", "Alpha.jpg", "Alpha.ass", "Alpha.srt"],
            ["Alpha.mp4", "Alpha.jpg", "Alpha.ass", "Alpha.srt"],
            ["Beta.mkv", "Beta.txt"],
        ])

    def assert_scan_reuses_paths_committed_before_its_write_lock(self, scan):
        plan = self.plan

        class InterleavedConnection(sqlite3.Connection):
            def execute(self, sql, parameters=()):
                if sql == "BEGIN IMMEDIATE":
                    # Another writer commits while this scanner is about to acquire the write lock.
                    import_incoming(plan)
                return super().execute(sql, parameters)

        with contextlib.closing(sqlite3.connect(self.db, factory=InterleavedConnection)) as conn:
            conn.row_factory = sqlite3.Row
            stats = scan(conn)
            self.assertEqual(stats["local_works_created"], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM local_works").fetchone()[0], 3)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM local_files WHERE file_type='video'").fetchone()[0], 3)

    def test_full_scan_indexes_under_write_lock(self):
        self.assert_scan_reuses_paths_committed_before_its_write_lock(
            lambda conn: scan_all(conn, [self.root], True, False)
        )

    def test_candidate_scan_indexes_under_write_lock(self):
        self.assert_scan_reuses_paths_committed_before_its_write_lock(
            lambda conn: scan_candidates(conn, [self.root], [self.person], True, False)
        )

    def test_partial_traversal_leaves_files_and_works_intact(self):
        first_person = self.root / "Aardvark"
        first_video = first_person / "ZZZ-101" / "video.mp4"
        first_video.parent.mkdir(parents=True)
        first_video.write_bytes(b"first video")
        supplements = self.person / "ABC-123 old" / "Subtitles"
        supplements.mkdir()
        subtitle = supplements / "original.srt"
        subtitle.write_bytes(b"fixture subtitle")
        with self.connection() as conn:
            scan_all(conn, [self.root], True, False)
            before = {
                table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY id")]
                for table in ("local_files", "local_works")
            }
            self.assertTrue(any(str(subtitle) in row for row in before["local_files"]))
        first_video.write_bytes(b"a changed video size")

        scandir = os.scandir

        def fail_on_subtitles(path):
            if Path(path) == supplements:
                raise OSError(errno.EIO, "unreadable fixture directory", str(path))
            return scandir(path)

        for mode in ("full", "candidate"):
            with self.subTest(mode=mode), self.connection() as conn:
                with patch.object(os, "scandir", side_effect=fail_on_subtitles):
                    with self.assertRaisesRegex(OSError, "unreadable fixture directory"):
                        if mode == "full":
                            scan_all(conn, [self.root], True, False)
                        else:
                            scan_candidates(conn, [self.root], [first_person, self.person], True, False)
                self.assertFalse(conn.in_transaction)
                for table, rows in before.items():
                    after = [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY id")]
                    self.assertEqual(after, rows)

    def test_stale_cleanup_keeps_sibling_with_same_root_prefix(self):
        selected_root = self.root / "Media"
        selected_root.mkdir()
        missing_in_scope = selected_root / "Actor" / "ABC-123"
        missing_in_sibling = self.root / "Media-backup" / "Actor" / "NEW-999"
        with self.connection() as conn:
            conn.execute("UPDATE local_works SET local_path = ? WHERE id = 11", (str(missing_in_scope),))
            conn.execute("INSERT INTO local_works(id,work_id,local_path) VALUES(12,2,?)", (str(missing_in_sibling),))
            conn.execute("INSERT INTO local_files(id,work_id,local_work_id,file_id) VALUES(22,2,12,'keep-sibling')")
        with self.connection() as conn:
            stats = scan_all(conn, [selected_root], True, True)
            self.assertEqual(stats["stale_local_works_deleted"], 1)
            self.assertEqual([row[0] for row in conn.execute("SELECT id FROM local_works")], [12])
            self.assertEqual([row[0] for row in conn.execute("SELECT file_id FROM local_files")], ["keep-sibling"])

    def test_western_cleanup_index_tracks_current_paths_across_nested_scopes(self):
        root = self.root / "Western"
        actor = root / "Actor"
        collection = actor / "Nested"
        moved = root / "Other" / "moved.mp4"
        keep = collection / "keep.mp4"
        sibling = root / "Actor-backup" / "keep.mp4"
        with patch("full_scan_core_library.WESTERN_ROOTS", [root, collection]), self.connection() as conn:
            conn.executemany("INSERT INTO local_works(id,work_id,local_path) VALUES(?,1,?)", [
                (12, str(collection / "../old.mp4")), (13, keep.as_posix()), (14, str(sibling)),
                (15, str(actor / "..private" / "not-scanned.mp4")),
            ])
            index = SingleVideoCleanupIndex(conn)
            self.assertEqual(index.stale_ids(actor, {path_key(keep)}), [12])
            self.assertEqual(index.stale_ids(collection, set()), [13])

            conn.execute("UPDATE local_works SET local_path=? WHERE id=12", (str(moved),))
            index.record(12, moved)
            inserted = collection / "inserted.mp4"
            conn.execute("INSERT INTO local_works(id,work_id,local_path) VALUES(16,1,?)", (str(inserted),))
            index.record(16, inserted)
            self.assertEqual(index.stale_ids(actor, {path_key(keep)}), [16])
            self.assertEqual(index.stale_ids(moved.parent, set()), [12])
            index.retire_unscanned(collection, {path_key(keep)}, build_indexes(conn), True, {"stale_local_works_deleted": 0})
            self.assertEqual(index.stale_ids(actor, {path_key(keep)}), [])
            self.assertEqual([row[0] for row in conn.execute("SELECT id FROM local_works ORDER BY id")], [11, 12, 13, 14, 15])

    def test_western_scan_cannot_match_a_local_row_retired_earlier_in_the_same_scan(self):
        root = self.root / "Western"
        first = root / "A-was"
        second = root / "B-now"
        first.mkdir(parents=True)
        second.mkdir()
        video = second / "existing video.mp4"
        video.write_bytes(b"fixture video")
        with self.connection() as conn:
            conn.execute("UPDATE local_works SET local_path=? WHERE id=11", (str(first / "old"),))
            conn.execute("UPDATE local_files SET file_path=? WHERE id=21", (str(video),))
        with patch("full_scan_core_library.WESTERN_ROOTS", [root]), self.connection() as conn:
            conn.execute("PRAGMA foreign_keys=ON")
            attach_core_image_store(conn, self.db)
            conn.execute("CREATE TABLE fanhao_images.images(owner_type TEXT,owner_id INTEGER,local_path TEXT,updated_at TEXT)")
            stats = scan_candidates(conn, [root], [first, second], True, False)
            self.assertEqual(stats["stale_local_works_deleted"], 1)
            row = conn.execute("SELECT id, work_id, local_path FROM local_works").fetchone()
            self.assertNotEqual(row["id"], 11)
            self.assertEqual(row["work_id"], 1, "the existing video still identifies the same work")
            self.assertEqual(row["local_path"], str(video))
            self.assertFalse(conn.execute("PRAGMA foreign_key_check").fetchall())

    def test_stale_cleanup_requires_confirmed_absence(self):
        unreadable_path = self.person / "ABC-123 old"
        stat = Path.stat

        def fail_on_indexed_path(path, *args, **kwargs):
            if path == unreadable_path:
                raise PermissionError(errno.EACCES, "unreadable fixture path", str(path))
            return stat(path, *args, **kwargs)

        with self.connection() as conn:
            with patch.object(Path, "stat", fail_on_indexed_path):
                with self.assertRaisesRegex(PermissionError, "unreadable fixture path"):
                    scan_candidates(conn, [self.root], [], True, True)
            self.assertFalse(conn.in_transaction)
            self.assertEqual(conn.execute("SELECT local_path FROM local_works WHERE id=11").fetchone()[0], str(unreadable_path))
            self.assertEqual(conn.execute("SELECT file_id FROM local_files WHERE id=21").fetchone()[0], "keep-existing-id")

    def test_stale_cleanup_rolls_back_if_selected_root_goes_offline(self):
        selected_root = self.root / "Media"
        selected_root.mkdir()
        indexed_path = selected_root / "Actor" / "ABC-123"
        with self.connection() as conn:
            conn.execute("UPDATE local_works SET local_path = ? WHERE id = 11", (str(indexed_path),))
        stat = Path.stat
        scandir = os.scandir
        root_disconnected = False

        def stat_with_disconnect(path, *args, **kwargs):
            nonlocal root_disconnected
            if path == indexed_path:
                root_disconnected = True
            return stat(path, *args, **kwargs)

        def scandir_with_disconnect(path):
            if root_disconnected and Path(path) == selected_root:
                raise FileNotFoundError(errno.ENOENT, "fixture root went offline", str(path))
            return scandir(path)

        with self.connection() as conn:
            with patch.object(Path, "stat", stat_with_disconnect), patch.object(os, "scandir", scandir_with_disconnect):
                with self.assertRaisesRegex(FileNotFoundError, "fixture root went offline"):
                    scan_all(conn, [selected_root], True, True)
            self.assertEqual(conn.execute("SELECT local_path FROM local_works WHERE id=11").fetchone()[0], str(indexed_path))
            self.assertEqual(conn.execute("SELECT file_id FROM local_files WHERE id=21").fetchone()[0], "keep-existing-id")


if __name__ == "__main__":
    unittest.main()
