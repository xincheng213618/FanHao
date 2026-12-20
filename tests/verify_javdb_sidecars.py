"""The actor backfill and the cached metadata export must agree on one info.txt."""
import io
import json
import sqlite3
import sys
import tempfile
import unittest
from argparse import Namespace
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

import backfill_javdb_actor_page as actor
import backfill_javdb_metadata as metadata
import sync_javdb_sidecars as sync


class InfoSidecarTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / "ABC-123"
        self.folder.mkdir()
        self.info = self.folder / "info.txt"
        self.extra = self.folder / "javdb-info.txt"
        self.text = "video_id: ABC-123\nvideo_title: Updated"
        self.target = actor.WorkTarget({"id": "w"}, None, "ABC-123", True, False)
        self.meta = actor.JavDbMeta(code="ABC-123", title="Updated", detail_url="")

    def backfill(self, overwrite=False):
        args = Namespace(no_write_files=False, overwrite_files=overwrite)
        with patch.object(actor, "work_folder_path", return_value=self.folder):
            return actor.write_sidecar_files(self.target, self.meta, b"", "", args)

    def test_actor_backfill_preserves_existing_and_rejects_conflicting_codes(self):
        self.assertIn("infoPath", self.backfill())
        self.info.write_text("识别码: ABC-123\n备注: local", encoding="utf-8")
        self.assertEqual(self.backfill(), {})
        self.assertIn("备注: local", self.info.read_text(encoding="utf-8"))
        self.assertFalse(self.extra.exists())
        self.assertIn("infoPath", self.backfill(overwrite=True))
        self.assertIn("video_title: Updated", self.info.read_text(encoding="utf-8"))
        for old in ["番号: ABC-456", "没有番号", "番号: ABC-123\nvideo_id: XYZ-123", "video_id: 12ABC-123"]:
            self.info.write_text(old, encoding="utf-8")
            self.assertEqual(self.backfill(overwrite=True), {})
            self.assertEqual(self.info.read_text(encoding="utf-8"), old)
        self.assertEqual(list(self.folder.iterdir()), [self.info])

    def test_legacy_files_are_left_for_reconciliation(self):
        self.extra.write_bytes(b"video_id: XYZ-999")
        for has_main in (False, True):
            if has_main:
                self.info.write_bytes(b"video_id: ABC-123")
            before = {f.name: f.read_bytes() for f in self.folder.iterdir()}
            for overwrite in (False, True):
                self.assertEqual(self.backfill(overwrite), {})
                self.assertIsNone(sync.save_info_text(self.folder, self.text, overwrite=overwrite, write=True))
                self.assertEqual(before, {f.name: f.read_bytes() for f in self.folder.iterdir()})

    def test_search_and_actor_lookup_match_whole_codes(self):
        for other in ("ABC-1234", "BC-123", "12ABC-123", "ABC-123-A", ""):
            movie = actor.ActorMovie(other, "Wrong", "")
            self.assertIsNone(actor.find_movie("ABC-123", {other: movie}))
            self.assertIsNone(metadata.choose_search_candidate("ABC-123", [{"code": other}]))
        exact = actor.ActorMovie("abc_123", "Correct", "")
        self.assertIs(actor.find_movie("ABC-123", {"ABC-1234": movie, exact.code: exact}), exact)
        self.assertEqual(metadata.choose_search_candidate("ABC-123", [{"code": exact.code}]), {"code": exact.code})

    def test_other_known_metadata_names_and_folder_mismatch(self):
        for name in ("info(1).txt", "info.source.txt", "info.txt.fanhao-partial"):
            folder = self.root / name / "ABC-123"
            folder.mkdir(parents=True)
            (folder / name).write_text(self.text, encoding="utf-8")
            self.assertIsNone(sync.save_info_text(folder, self.text, overwrite=True, write=True))
            self.assertFalse((folder / "info.txt").exists())
        other = self.root / "ABC-1234"
        other.mkdir()
        self.assertIsNone(sync.save_info_text(other, self.text, expected_code="ABC-123", overwrite=True, write=True))
        self.assertFalse((other / "info.txt").exists())

    def test_wrong_detail_cannot_reach_database_or_files(self):
        self.meta.code = "ABC-1234"
        self.assertEqual(self.backfill(), {})
        self.assertFalse(self.info.exists())
        stats = {"miss": 0}
        log = self.root / "log.jsonl"
        movie = actor.ActorMovie(self.target.code, "Expected", "")
        with patch.object(actor, "metadata_from_movie", return_value=self.meta), \
                patch.object(actor, "pause"), patch.object(actor, "upsert_work_info") as upsert, \
                redirect_stdout(io.StringIO()):
            actor.process_targets(None, None, {}, [self.target], {movie.code: movie},
                                  Namespace(write=True, no_cache_images=True), stats, log)
        upsert.assert_not_called()
        self.assertEqual(stats["miss"], 1)
        self.assertIn("detail code mismatch", log.read_text(encoding="utf-8"))
        self.assertFalse(self.info.exists())

    def test_overwrite_leaves_concurrent_edit_intact(self):
        self.info.write_text("video_id: ABC-123", encoding="utf-8")
        original = sync.choose_info_path
        calls = 0

        def edit_during_write(folder, overwrite):
            nonlocal calls
            calls += 1
            if calls == 2:
                self.info.write_text("video_id: DEF-456\nLocal edit", encoding="utf-8")
            return original(folder, overwrite)

        with patch.object(sync, "choose_info_path", side_effect=edit_during_write):
            self.assertIsNone(sync.save_info_text(self.folder, self.text, overwrite=True, write=True))
        self.assertIn("Local edit", self.info.read_text(encoding="utf-8"))
        self.assertEqual(list(self.folder.iterdir()), [self.info])

    def test_cached_export_preview_and_repeat(self):
        index = self.root / "library.json"
        index.write_text(json.dumps({"works": [{"id": "w"}]}), encoding="utf-8")
        db = self.root / "fixture.sqlite"
        conn = sqlite3.connect(db)
        try:
            conn.executescript("""
                CREATE TABLE work_info(work_id, raw_text, fields_json, status);
                CREATE TABLE work_covers(work_id, cover_blob, cover_mime, cover_url);
            """)
            conn.execute("INSERT INTO work_info VALUES ('w', ?, '[]', 'ok')", (self.text,))
            conn.commit()
        finally:
            conn.close()

        def run(*flags):
            argv = ["sync", "--db", str(db), "--library-index", str(index), "--all-sources", *flags]
            with patch.object(sync, "work_folder_path", return_value=self.folder), \
                    patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()) as output:
                sync.main()
            return json.loads(output.getvalue())

        self.assertEqual(run()["info_pending"], 1)
        self.assertFalse(self.info.exists())
        index.write_text(json.dumps({"works": [{"id": "w", "directoryName": "ABC-1234"}]}), encoding="utf-8")
        self.assertEqual(run("--write", "--overwrite")["info_written"], 0)
        self.assertFalse(self.info.exists())
        index.write_text(json.dumps({"works": [{"id": "w"}]}), encoding="utf-8")
        self.assertEqual(run("--write")["info_written"], 1)
        self.assertEqual(run("--write")["info_pending"], 0)
        self.assertFalse(self.extra.exists())
        self.info.write_bytes(b"video_id: XYZ-123")
        self.assertEqual(run("--overwrite", "--write")["info_written"], 0)
        self.assertEqual(self.info.read_bytes(), b"video_id: XYZ-123")
        self.assertIsNone(sync.save_info_text(self.folder, "", overwrite=True, write=True))


if __name__ == "__main__":
    unittest.main()
