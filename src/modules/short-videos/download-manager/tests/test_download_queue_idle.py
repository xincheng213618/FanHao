from __future__ import annotations

import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch


MODULE_DIR = Path(__file__).resolve().parents[1]
if str(MODULE_DIR) not in sys.path:
    sys.path.insert(0, str(MODULE_DIR))

from manager_core.queue import (
    clear_download_queue_changed,
    notify_download_queue_changed,
    queue_pending_count,
    set_download_queue_change_handler,
    wait_for_download_queue_changed,
)
from manager_core import database, download_supervisor, profiles_links, runtime, server
from manager_core.domain_manifest import persist_download_record
from manager_core.http_api import Handler


class DownloadQueueIdleTests(unittest.TestCase):
    def tearDown(self) -> None:
        set_download_queue_change_handler(None)
        clear_download_queue_changed()

    def test_pending_count_is_a_single_read_only_query(self) -> None:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.executescript(
            """
            CREATE TABLE links (
              id INTEGER PRIMARY KEY,
              profile_id INTEGER NOT NULL,
              status TEXT NOT NULL
            );
            CREATE TABLE profile_download_queue (
              profile_id INTEGER PRIMARY KEY,
              enabled INTEGER NOT NULL
            );
            INSERT INTO profile_download_queue(profile_id, enabled) VALUES(1, 1), (2, 0);
            INSERT INTO links(profile_id, status) VALUES
              (1, 'pending'), (1, 'downloaded'), (2, 'pending');
            """
        )
        statements: list[str] = []
        conn.set_trace_callback(statements.append)
        before_changes = conn.total_changes

        self.assertEqual(queue_pending_count(conn), 1)

        self.assertEqual(conn.total_changes, before_changes)
        self.assertEqual(len(statements), 1)
        self.assertTrue(statements[0].lstrip().upper().startswith("SELECT COUNT(*)"))
        conn.close()

    def test_queue_change_signal_wakes_an_idle_waiter(self) -> None:
        clear_download_queue_changed()
        timer = threading.Timer(0.05, notify_download_queue_changed)
        timer.start()
        started = time.monotonic()
        try:
            self.assertTrue(wait_for_download_queue_changed(1.0))
        finally:
            timer.cancel()
        self.assertLess(time.monotonic() - started, 0.5)

    def test_queue_change_invokes_registered_runtime_repair(self) -> None:
        repair = MagicMock()
        set_download_queue_change_handler(repair)

        notify_download_queue_changed()

        repair.assert_called_once_with()

    def test_online_stop_wakes_waiter_without_calling_runtime_repair(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="fanhao-download-stop-")
        self.addCleanup(temp.cleanup)
        database_path = patch.object(database, "DB_PATH", Path(temp.name).resolve() / "manager.sqlite")
        database_path.start()
        self.addCleanup(database_path.stop)
        with database.db() as conn:
            conn.execute("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)")

        manager = download_supervisor.SidecarDownloadManager()
        manager.active = True
        repair_calls = []

        def repair() -> None:
            # This is the same non-reentrant lock path as ensure_automatic_downloads.
            repair_calls.append(manager.snapshot())

        set_download_queue_change_handler(repair)
        handler = object.__new__(Handler)
        handler.path = "/api/download/stop"
        handler.read_json = MagicMock(return_value={})
        handler.send_json = MagicMock()
        with (
            patch("manager_core.http_api.download_manager", manager),
            patch.object(manager, "_reset_active_jobs"),
            patch.object(download_supervisor, "add_event"),
        ):
            thread = threading.Thread(target=handler.do_POST, daemon=True)
            thread.start()
            thread.join(0.5)
            self.assertFalse(thread.is_alive(), "online stop reacquired its own manager lock")
            handler.send_json.assert_called_once_with({"ok": True})
        self.assertTrue(manager.stop_event.is_set())
        self.assertTrue(wait_for_download_queue_changed(0))
        self.assertEqual(repair_calls, [], "stop must not restart an inactive watcher")
        notify_download_queue_changed()
        self.assertEqual(len(repair_calls), 1, "committed producers must still repair the watcher")

    def test_newly_inserted_link_notifies_the_idle_watcher(self) -> None:
        connection = MagicMock()

        def execute(sql: str, _params: object = None) -> MagicMock:
            result = MagicMock()
            normalized = " ".join(sql.split())
            if normalized.startswith("SELECT sec_uid, tab FROM profiles"):
                result.fetchone.return_value = {"sec_uid": "MS4wQueueSignal", "tab": "post"}
            elif normalized.startswith("SELECT id FROM links"):
                result.fetchone.return_value = None
            elif "GROUP BY author_uid" in normalized:
                result.fetchone.return_value = None
            return result

        connection.execute.side_effect = execute
        database_context = MagicMock()
        database_context.__enter__.return_value = connection
        database_context.__exit__.return_value = False

        with (
            patch.object(profiles_links, "db", return_value=database_context),
            patch.object(profiles_links, "ensure_profile_in_download_queue"),
            patch.object(profiles_links, "notify_download_queue_changed") as notify,
        ):
            inserted, updated = profiles_links.upsert_links(
                1,
                [
                    {
                        "aweme_id": "7550000000000000001",
                        "url": "https://www.douyin.com/video/7550000000000000001",
                        "author_sec_uid": "MS4wQueueSignal",
                    }
                ],
            )

        self.assertEqual((inserted, updated), (1, 0))
        notify.assert_called_once_with()

    def test_start_uses_global_queue_when_current_profile_does_not_resolve(self) -> None:
        manager = download_supervisor.SidecarDownloadManager()
        connection = MagicMock()

        def execute(sql: str, _params: object = None) -> MagicMock:
            result = MagicMock()
            if "SELECT COUNT(*) c FROM links WHERE status='pending' AND profile_id=?" in sql:
                result.fetchone.return_value = {"c": 0}
            return result

        connection.execute.side_effect = execute
        database_context = MagicMock()
        database_context.__enter__.return_value = connection
        database_context.__exit__.return_value = False
        supervisor_thread = MagicMock()

        with (
            patch.object(manager, "_clear_failure_guard_locked"),
            patch.object(download_supervisor, "db", return_value=database_context),
            patch.object(download_supervisor, "sync_download_queue"),
            patch.object(download_supervisor, "next_download_queue_profile", return_value=42),
            patch.object(download_supervisor, "queue_pending_count", return_value=3),
            patch.object(download_supervisor, "create_job", return_value=1001),
            patch.object(download_supervisor, "download_timing"),
            patch.object(download_supervisor, "add_event"),
            patch.object(download_supervisor.threading, "Thread", return_value=supervisor_thread),
        ):
            result = manager.start(8, profile_id=None, watch_new=True)

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["pending"], 3)
        self.assertEqual(manager.profile_id, 42)
        supervisor_thread.start.assert_called_once_with()

    def test_failed_output_preflight_releases_supervisor_and_keeps_links_for_retry(self) -> None:
        manager = download_supervisor.SidecarDownloadManager()

        def post(path: str) -> dict:
            handler = object.__new__(Handler)
            handler.path = path
            handler.read_json = MagicMock(return_value={"concurrency": 1, "watch_new": False})
            handler.send_json = MagicMock()
            handler.do_POST()
            return handler.send_json.call_args.args[0]

        submitted = []

        def complete_fixture_download(_job_id, _port, links, _output_dir, _active):
            with database.db() as conn:
                for link in links:
                    row = conn.execute("SELECT status FROM links WHERE id=?", (link["id"],)).fetchone()
                    self.assertEqual(row["status"], "downloading")
                    submitted.append(link["id"])
                    conn.execute("UPDATE links SET status='downloaded' WHERE id=?", (link["id"],))
            return len(links), len(links), 0

        with tempfile.TemporaryDirectory(prefix="fanhao-download-preflight-") as temp:
            root = Path(temp).resolve()
            storage, logs = root / "data", root / "logs"
            blocked_output = root / "occupied-output"
            blocked_output.write_text("unrelated file", encoding="utf-8")
            with (
                patch.multiple(database, DATA_DIR=storage, DB_PATH=storage / "downloads.sqlite",
                    CONFIG_DIR=storage / "configs", LOG_DIR=logs),
                patch.object(runtime, "LOG_DIR", logs),
                patch("manager_core.http_api.download_manager", manager),
                patch.object(manager, "_ensure_sidecar", return_value=12345) as ensure_sidecar,
                patch.object(manager, "_submit_links", side_effect=complete_fixture_download),
                patch.object(threading, "excepthook") as thread_failure,
            ):
                database.init_db()
                database.set_setting("library_output_dir", str(blocked_output))
                with database.db() as conn:
                    profile_id = conn.execute(
                        "INSERT INTO profiles (url, created_at, updated_at) VALUES (?, 'now', 'now')",
                        ("https://synthetic.invalid/profile",),
                    ).lastrowid
                    link_id = conn.execute(
                        "INSERT INTO links (profile_id, aweme_id, kind, url, discovered_at, last_seen_at) "
                        "VALUES (?, 'fixture', 'video', ?, 'now', 'now')",
                        (profile_id, "https://synthetic.invalid/video"),
                    ).lastrowid
                    existing = dict(conn.execute("SELECT * FROM links WHERE id=?", (link_id,)).fetchone())

                failed = post("/api/download/start")
                self.assertTrue(failed["ok"], failed)
                manager.supervisor.join(5)
                self.assertFalse(manager.supervisor.is_alive())
                self.assertFalse(manager.active, "a dead supervisor must release start admission")
                self.assertFalse(manager.active_jobs)
                thread_failure.assert_not_called()
                ensure_sidecar.assert_not_called()
                with database.db() as conn:
                    receipt = conn.execute("SELECT * FROM jobs WHERE id=?", (failed["job_id"],)).fetchone()
                    self.assertEqual(receipt["status"], "failed")
                    self.assertTrue(receipt["finished_at"])
                    self.assertIn(blocked_output.name, receipt["message"])
                    self.assertEqual(dict(conn.execute("SELECT * FROM links WHERE id=?", (link_id,)).fetchone()), existing)
                    self.assertEqual(queue_pending_count(conn), 1)
                self.assertEqual(blocked_output.read_text(encoding="utf-8"), "unrelated file")
                self.assertFalse(post("/api/download/stop")["ok"], "a reaped failed job has no process to stop")

                output = root / "healthy-output"
                database.set_setting("library_output_dir", str(output))
                retried = post("/api/download/start")
                self.assertTrue(retried["ok"], retried)
                self.assertNotEqual(retried["job_id"], failed["job_id"])
                manager.supervisor.join(5)
                self.assertFalse(manager.supervisor.is_alive())
                self.assertFalse(manager.active)
                ensure_sidecar.assert_called_once_with(str(output), 1)
                self.assertEqual(submitted, [link_id])
                with database.db() as conn:
                    job = conn.execute("SELECT status, success FROM jobs WHERE id=?", (retried["job_id"],)).fetchone()
                    self.assertEqual((job["status"], job["success"]), ("complete", 1))
                    link = conn.execute("SELECT status, attempts FROM links WHERE id=?", (link_id,)).fetchone()
                    self.assertEqual((link["status"], link["attempts"]), ("downloaded", 1))

    def test_supervisor_rechecks_queue_after_local_reuse_and_sidecar_settlement(self) -> None:
        cases = {
            "finite_limit": ("complete", ["downloaded", "downloaded", "pending"], 2),
            "finite_drain": ("complete", ["downloaded", "downloaded", "downloaded"], 4),
            "watcher": ("stopped", ["downloaded", "downloaded", "downloaded"], 4),
            "active_stop": ("stopped", ["downloaded", "pending", "pending"], 2),
            "unguarded_failure": ("complete", ["downloaded", "failed", "downloaded"], 4),
            "failure_guard": ("stopped", ["downloaded", "failed", "pending"], 2),
            "cycle_cooldown": ("stopped", ["downloaded", "downloaded", "pending"], 2),
            "quality_retry": ("stopped", ["downloaded", "pending", "pending"], 2),
            "anti_bot_disabled": ("stopped", ["downloaded", "pending", "pending"], 2),
            "submit_requeue": ("stopped", ["downloaded", "pending", "pending"], 2),
        }
        defers = {"quality_retry", "anti_bot_disabled", "submit_requeue"}
        for mode, (expected_status, expected_links, expected_claims) in cases.items():
            with self.subTest(mode=mode), tempfile.TemporaryDirectory(prefix="fanhao-queue-drain-") as temp:
                root = Path(temp).resolve()
                storage, logs, output = root / "data", root / "logs", root / "media"
                output.mkdir()
                manager = download_supervisor.SidecarDownloadManager()
                idle_pending, stop_results, phases = [], [], []
                records = {}
                watch_new = mode == "watcher" or mode in defers

                def post(api_path, body=None):
                    handler = object.__new__(Handler)
                    handler.path = api_path
                    handler.read_json = MagicMock(return_value=body or {})
                    handler.send_json = MagicMock()
                    handler.do_POST()
                    return handler.send_json.call_args.args[0]

                def wait_for_work(_timeout):
                    with database.db() as conn:
                        idle_pending.append(queue_pending_count(conn))
                    stop_results.append(post("/api/download/stop")["ok"])
                    return True

                def sidecar_response(_port, method, api_path, payload=None):
                    if method == "POST":
                        phases.append("submitted")
                        if phases.count("submitted") > 1:
                            manager.stop_event.set()
                            raise AssertionError("a deferred fixture link was submitted repeatedly")
                        self.assertEqual(api_path, "/api/v1/download")
                        self.assertEqual(payload["url"], "https://synthetic.invalid/work-2")
                        if mode == "submit_requeue":
                            with database.db() as conn:
                                persist_download_record(conn, output, records[2], source="fixture")
                            raise TimeoutError("fixture timeout")
                        return {"job_id": "fixture-sidecar"}
                    self.assertEqual(api_path, "/api/v1/jobs/fixture-sidecar")
                    self.assertIn("fixture-sidecar", manager.active_jobs)
                    with database.db() as conn:
                        attempt = conn.execute("SELECT status FROM download_attempts").fetchone()
                        self.assertEqual(attempt["status"], "running")
                    phases.append("polled")
                    if mode == "active_stop":
                        stop_results.append(post("/api/download/stop")["ok"])
                        return {"status": "running"}
                    if mode in {"unguarded_failure", "failure_guard"}:
                        return {"status": "failed", "error": "fixture sidecar failure"}
                    if mode == "anti_bot_disabled":
                        return {"status": "failed", "error": "empty 200 fixture response"}
                    if mode == "finite_drain" and phases.count("polled") == 1:
                        return {"status": "running", "progress": {"phase": "fixture download"}}
                    return {"status": "success", "success": 1, "records": [records[2]]}

                with (
                    patch.multiple(database, DATA_DIR=storage, DB_PATH=storage / "downloads.sqlite",
                        CONFIG_DIR=storage / "configs", LOG_DIR=logs),
                    patch.object(runtime, "LOG_DIR", logs),
                    patch("manager_core.http_api.download_manager", manager),
                    patch.object(manager, "_ensure_sidecar", return_value=12345),
                    patch.object(manager, "_claim_queue_batch", wraps=manager._claim_queue_batch) as claim,
                    patch.object(manager, "_enter_failure_guard") as guard,
                    patch.object(manager, "_enter_cycle_cooldown") as cooldown,
                    patch.object(download_supervisor, "wait_for_download_queue_changed", side_effect=wait_for_work),
                    patch("manager_core.sidecar_runtime.sidecar_json", side_effect=sidecar_response),
                ):
                    database.init_db()
                    database.set_setting("library_output_dir", str(output))
                    database.set_setting("failure_guard_threshold", "1" if mode == "failure_guard" else "0")
                    database.set_setting("download_cycle_limit", "1" if mode == "cycle_cooldown" else "0")
                    with database.db() as conn:
                        profile_id = conn.execute(
                            "INSERT INTO profiles (url, created_at, updated_at) VALUES (?, 'now', 'now')",
                            ("https://synthetic.invalid/profile",),
                        ).lastrowid
                        for index in (1, 2, 3):
                            aweme_id, filename = f"work-{index}", f"record-{index}.html"
                            (output / filename).write_text("fixture article", encoding="utf-8")
                            record = {"aweme_id": aweme_id, "media_type": "article", "file_paths": [filename]}
                            if index == 2 and mode in {"quality_retry", "submit_requeue"}:
                                record["file_paths"] = ["missing.html"]
                            records[index] = record
                            if index != 2 or mode in {"finite_limit", "watcher"}:
                                persist_download_record(conn, output, record, source="fixture")
                            conn.execute(
                                "INSERT INTO links (profile_id, aweme_id, kind, media_type, url, create_time, "
                                "discovered_at, last_seen_at) VALUES (?, ?, 'article', 'article', ?, ?, 'now', 'now')",
                                (profile_id, aweme_id, f"https://synthetic.invalid/{aweme_id}", -index),
                            )

                    started = post("/api/download/start", {
                        "concurrency": 1,
                        "watch_new": watch_new,
                        "limit": 2 if mode == "finite_limit" else 0,
                    })
                    self.assertTrue(started["ok"], started)
                    manager.supervisor.join(5)
                    if manager.supervisor.is_alive():
                        post("/api/download/stop")
                        manager.supervisor.join(5)
                        self.fail("the download supervisor never reached its expected wait or terminal state")
                    self.assertFalse(manager.supervisor.is_alive())
                    self.assertFalse(manager.active)
                    self.assertEqual(claim.call_count, expected_claims)
                    self.assertEqual(idle_pending, [expected_links.count("pending")] if watch_new else [])
                    self.assertEqual(stop_results, [True] if watch_new or mode == "active_stop" else [])
                    self.assertEqual(guard.call_count, int(mode == "failure_guard"))
                    self.assertEqual(cooldown.call_count, int(mode == "cycle_cooldown"))
                    with database.db() as conn:
                        job = conn.execute("SELECT * FROM jobs WHERE id=?", (started["job_id"],)).fetchone()
                        self.assertEqual(job["status"], expected_status)
                        self.assertEqual(job["success"], expected_links.count("downloaded"))
                        self.assertEqual(job["processed"],
                            sum(status != "pending" for status in expected_links) + int(mode == "anti_bot_disabled"))
                        self.assertEqual([row["status"] for row in conn.execute("SELECT status FROM links ORDER BY id")],
                            expected_links)
                        if mode == "finite_drain":
                            attempt = conn.execute("SELECT status, finished_at FROM download_attempts").fetchone()
                            self.assertEqual(attempt["status"], "downloaded")
                            self.assertTrue(attempt["finished_at"])
                        if mode in defers:
                            row = conn.execute("SELECT attempts FROM links WHERE aweme_id='work-2'").fetchone()
                            self.assertEqual(row["attempts"], 1)
                            if mode != "submit_requeue":
                                attempt = conn.execute("SELECT status, finished_at FROM download_attempts").fetchone()
                                self.assertEqual(attempt["status"], "requeued" if mode == "quality_retry" else "pending")
                                self.assertTrue(attempt["finished_at"])
                    if mode == "finite_drain":
                        self.assertEqual(phases, ["submitted", "polled", "polled"])

    def test_global_watcher_starts_even_when_queue_is_empty(self) -> None:
        manager = download_supervisor.SidecarDownloadManager()
        connection = MagicMock()
        database_context = MagicMock()
        database_context.__enter__.return_value = connection
        database_context.__exit__.return_value = False
        supervisor_thread = MagicMock()

        with (
            patch.object(manager, "_clear_failure_guard_locked"),
            patch.object(download_supervisor, "db", return_value=database_context),
            patch.object(download_supervisor, "sync_download_queue"),
            patch.object(download_supervisor, "next_download_queue_profile", return_value=None),
            patch.object(download_supervisor, "queue_pending_count", return_value=0),
            patch.object(download_supervisor, "create_job", return_value=1002),
            patch.object(download_supervisor, "download_timing"),
            patch.object(download_supervisor, "add_event"),
            patch.object(download_supervisor.threading, "Thread", return_value=supervisor_thread),
        ):
            result = manager.start(8, profile_id=None, watch_new=True, manual=False)

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["pending"], 0)
        self.assertIsNone(manager.profile_id)
        self.assertTrue(manager.active)
        supervisor_thread.start.assert_called_once_with()

    def test_server_starts_automatic_global_watcher(self) -> None:
        with (
            patch.object(server, "setting", return_value="11"),
            patch.object(server.download_manager, "start", return_value={"ok": True}) as start,
        ):
            result = server.start_automatic_downloads()

        self.assertTrue(result["ok"])
        start.assert_called_once_with(
            11,
            retry_failed=False,
            limit=0,
            profile_id=None,
            watch_new=True,
            manual=False,
        )

    def test_server_repairs_an_inactive_unguarded_watcher(self) -> None:
        with (
            patch.object(server.runtime, "APP_QUIT_REQUESTED", False),
            patch.object(
                server.download_manager,
                "snapshot",
                return_value={"active": False, "failure_guard": {"active": False}},
            ),
            patch.object(server, "start_automatic_downloads", return_value={"ok": True}) as start,
        ):
            result = server.ensure_automatic_downloads()

        self.assertTrue(result["started"])
        start.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
