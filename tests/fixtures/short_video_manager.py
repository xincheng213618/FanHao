"""Only the real download-manager routes used by the short-video dashboard.

The manager's application launcher, scheduler and download workers are never
started. The Node fixture supplies a new empty root and owns the lifetime.
"""
from http.server import HTTPServer
import os
from pathlib import Path
import sys
from threading import Thread
from urllib.parse import urlparse

root = Path(sys.argv[1]).resolve(strict=True)
if not root.name.startswith("fanhao-sv-management-"):
    raise RuntimeError("Expected an isolated fixture directory")
os.environ.update({
    "DOUYIN_MANAGER_DATA_DIR": str(root / "manager"),
    "DOUYIN_MANAGER_LOG_DIR": str(root / "logs"),
    "DOUYIN_DOWNLOADER_ROOT": str(root / "no-downloader"),
    "FANHAO_SHORT_VIDEO_DB": str(root / "unavailable.sqlite"),
    "FANHAO_SHORT_VIDEO_STORAGE_ROOT": str(root / "media"),
    "LOCALAPPDATA": str(root / "local"),
    "APPDATA": str(root / "roaming"),
})
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src/modules/short-videos/download-manager"))
from manager_core import database, extraction, http_api
from manager_core.config import DB_PATH

if DB_PATH.resolve() != root / "manager" / "douyin_downloads.sqlite":
    raise RuntimeError("The fixture must own its database")
database.init_db()


def simulated_collection(**request):
    # Check the effective parameters after the real profile parser.
    assert request["request_type"] == "extract" and not request["full_scan"]
    assert request["args"][1:] == (50, 120, 16, False, 6)
    return {"ok": True, "job_id": 502, "queued": True}


extraction._submit_collection_request = simulated_collection


class FixtureHandler(http_api.Handler):
    def do_GET(self):
        if urlparse(self.path).path not in {"/api/links", "/api/status"}:
            return self.send_error(404)
        super().do_GET()

    def do_POST(self):
        if self.path not in {"/api/links/import", "/api/links/retry", "/api/extract/start", "/api/profiles/follow"}:
            return self.send_error(404)
        super().do_POST()

    def do_PUT(self):
        self.send_error(404)

    do_HEAD = do_PUT
    do_DELETE = do_PUT


with HTTPServer(("127.0.0.1", 0), FixtureHandler) as fixture:
    worker = Thread(target=fixture.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    worker.start()
    print(fixture.server_port, flush=True)
    sys.stdin.readline()
    fixture.shutdown()
    worker.join()
