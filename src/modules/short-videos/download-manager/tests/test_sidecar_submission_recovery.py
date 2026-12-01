from __future__ import annotations

import unittest

from tests import test_manager_database_lifecycle


class SidecarSubmissionRecoveryTests(unittest.TestCase):
    run_isolated = test_manager_database_lifecycle.ManagerDatabaseLifecycleTests.run_isolated

    def test_sidecar_receipts_belong_to_the_submission_that_sent_them(self):
        self.run_isolated(r'''
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
from unittest.mock import MagicMock, patch

from manager_core.database import DATA_DIR, db, init_db, set_setting
from manager_core.download_supervisor import SidecarDownloadManager
from manager_core.http_api import Handler

init_db()
output = DATA_DIR / "media"
output.mkdir()
set_setting("library_output_dir", str(output))
set_setting("failure_guard_threshold", "0")
(output / "gallery.jpg").write_text("fixture gallery", encoding="utf-8")
(output / "music.mp3").write_text("fixture audio", encoding="utf-8")
submissions = set()
state = {}


class Sidecar(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        state["posts"].append(self.path)
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        state["payload"] = payload
        if state["mode"] == "legacy_direct":
            self.reply({"job_id": "current", "url": state["url"]})
        else:
            self.reply({"error": "fixture lost submission response"}, 503)

    def do_GET(self):
        request = urlsplit(self.path)
        request_id = state["payload"].get("request_id")
        old = {
            "job_id": "old",
            "url": state["url"],
            "status": "success",
            "created_at": "2099-01-01T00:00:00Z",
            "success": 1,
            "records": [state["old_record"]],
        }
        job = {"job_id": "current", "url": state["url"], "request_id": request_id}
        if request.path == "/api/v1/jobs":
            state["lookups"].append(parse_qs(request.query))
            jobs = [
                old,
                {**old, "job_id": "other-token", "request_id": "another-request"},
                {**job, "job_id": "other-url", "url": "https://synthetic.invalid/other", "status": "running"},
            ]
            if state["mode"] in {"pending", "running", "success", "failed"}:
                jobs.append({**job, "status": state["mode"]})
            elif state["mode"] == "ambiguous":
                jobs.extend([{"status": "running", **job}, {**job, "job_id": "duplicate", "status": "success"}])
            self.reply({"jobs": jobs})
            return
        state["polled"].append(request.path)
        if request.path != "/api/v1/jobs/current":
            self.reply(old)
            return
        if state["mode"] == "failed":
            self.reply({**job, "status": "failed", "error": "fixture current job failed"})
        else:
            self.reply({**job, "status": "success", "success": 1, "records": [state["current_record"]]})


server = ThreadingHTTPServer(("127.0.0.1", 0), Sidecar)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    for mode in ("stale", "ambiguous", "pending", "running", "success", "failed", "legacy_direct"):
        url = f"https://synthetic.invalid/{mode}"
        record = {"aweme_id": mode, "media_type": "gallery", "file_paths": ["gallery.jpg"]}
        state.update(mode=mode, url=url, old_record=record,
            current_record={**record, "file_paths": ["gallery.jpg", "music.mp3"]},
            posts=[], lookups=[], polled=[])
        with db() as conn:
            profile = conn.execute(
                "INSERT INTO profiles(url, created_at, updated_at) VALUES (?, 'now', 'now')",
                (url + "/profile",),
            ).lastrowid
            link = conn.execute(
                "INSERT INTO links (profile_id, aweme_id, kind, media_type, url, discovered_at, last_seen_at, "
                "download_intent, gallery_music_status) "
                "VALUES (?, ?, 'note', 'gallery', ?, 'now', 'now', 'gallery_music', 'queued')",
                (profile, mode, url),
            ).lastrowid

        manager = SidecarDownloadManager()
        handler = Handler.__new__(Handler)
        handler.path = "/api/download/start"
        handler.read_json = MagicMock(return_value={"concurrency": 1, "watch_new": False, "limit": 1})
        handler.send_json = MagicMock()
        with (
            patch("manager_core.http_api.download_manager", manager),
            patch.object(manager, "_ensure_sidecar", return_value=server.server_address[1]),
        ):
            handler.do_POST()
            response = handler.send_json.call_args.args[0]
            assert response["ok"], response
            manager.supervisor.join(5)
            if manager.supervisor.is_alive():
                manager.stop()
                manager.supervisor.join(5)
                raise AssertionError("fixture download did not settle")

        request = state["payload"]
        token = request["request_id"]
        assert re.fullmatch("[a-f0-9]{32}", token) and token not in submissions, request
        submissions.add(token)
        assert request["url"] == url and state["posts"] == ["/api/v1/download"], state
        assert state["lookups"] == ([] if mode == "legacy_direct" else [{"request_id": [token]}]), state
        proved = mode not in {"stale", "ambiguous"}
        assert state["polled"] == (["/api/v1/jobs/current"] if proved else []), state
        completed = proved and mode != "failed"
        with db() as conn:
            stored = conn.execute(
                "SELECT status, download_intent, gallery_music_status FROM links WHERE id=?", (link,)
            ).fetchone()
            receipt = conn.execute(
                "SELECT processed, success, failed FROM jobs WHERE id=?", (response["job_id"],)
            ).fetchone()
            attempts = conn.execute(
                "SELECT sidecar_job_id, status, finished_at FROM download_attempts WHERE job_id=?",
                (response["job_id"],),
            ).fetchall()
        assert tuple(stored) == (
            ("downloaded", None, "downloaded") if completed else ("failed", "gallery_music", "failed")
        ), (mode, dict(stored))
        assert tuple(receipt) == (1, int(completed), int(not completed)), (mode, dict(receipt))
        assert len(attempts) == int(proved), (mode, [dict(row) for row in attempts])
        if proved:
            assert attempts[0]["sidecar_job_id"] == "current"
            assert attempts[0]["status"] == ("downloaded" if completed else "failed")
            assert attempts[0]["finished_at"]
finally:
    server.shutdown()
    server.server_close()
    thread.join(5)
''')


if __name__ == "__main__":
    unittest.main()
