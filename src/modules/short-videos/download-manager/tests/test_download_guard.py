from __future__ import annotations

import unittest

from tests import test_manager_database_lifecycle


class DownloadGuardTests(unittest.TestCase):
    run_isolated = test_manager_database_lifecycle.ManagerDatabaseLifecycleTests.run_isolated

    def test_legacy_guard_keeps_deadline_without_claiming_a_measured_count(self):
        self.run_isolated(r'''
import json
import time
from unittest.mock import patch
from manager_core.config import DOWNLOAD_GUARD_STATE_SETTING
from manager_core.database import init_db, set_setting
from manager_core.download_supervisor import SidecarDownloadManager

init_db()
until = time.time() + 1800
set_setting(DOWNLOAD_GUARD_STATE_SETTING, json.dumps({
    "until": until, "reason": "连续 11 次下载失败，疑似触发平台保护",
    "consecutive": 11, "kind": "failure_guard", "concurrency": 8,
}))
manager = SidecarDownloadManager()
with patch("manager_core.download_guard.threading.Timer"):
    assert manager.restore_failure_guard()
    assert manager.failure_guard_until == until
    assert "11" not in manager.failure_guard_reason
    assert manager.failure_guard_consecutive == 0
''')

    def test_two_refusals_pause_without_inflating_counts_or_losing_inflight_links(self):
        self.run_isolated(r'''
from unittest.mock import patch

from manager_core.database import DATA_DIR, db, init_db, set_setting
from manager_core.download_supervisor import SidecarDownloadManager

init_db()
output = DATA_DIR / "media"
set_setting("library_output_dir", str(output))
set_setting("failure_guard_threshold", "10")
with db() as conn:
    profile_id = conn.execute(
        "INSERT INTO profiles(url,created_at,updated_at) VALUES ('https://fixture.invalid/', 'now','now')"
    ).lastrowid
    for i in range(8):
        conn.execute(
            "INSERT INTO links(profile_id,aweme_id,kind,url,discovered_at,last_seen_at) "
            "VALUES(?,?,'video',?,'now','now')",
            (profile_id, str(100000000 + i), f"https://fixture.invalid/work/{i}"),
        )

submitted = []
def sidecar(port, method, path, payload=None):
    if method == "POST":
        key = f"fixture-{len(submitted)}"
        submitted.append(key)
        return {"job_id": key}
    if path.rsplit("/", 1)[-1] in submitted[:2]:
        return {"status": "failed", "error": "Empty 200 response for /aweme/v1/web/aweme/detail/ (anti-bot)"}
    return {"status": "running"}

manager = SidecarDownloadManager()
with (
    patch.object(manager, "_ensure_sidecar", return_value=12345),
    patch("manager_core.sidecar_runtime.sidecar_json", side_effect=sidecar),
    patch("manager_core.download_guard.threading.Timer") as timer,
):
    started = manager.start(8, watch_new=False)
    assert started["ok"], started
    manager.supervisor.join(10)
    assert not manager.supervisor.is_alive()
    assert len(submitted) == 8, submitted
    guard = manager.snapshot()["failure_guard"]
    assert guard["active"] and guard["kind"] == "risk_control", guard
    assert guard["consecutive"] == 2 and guard["threshold"] == 10, guard
    assert "2 个作品" in guard["reason"] and "11" not in guard["reason"], guard
    assert timer.call_args.args[0] == 3600
    with db() as conn:
        job = conn.execute("SELECT * FROM jobs WHERE id=?", (started["job_id"],)).fetchone()
        assert (job["status"], job["failed"], job["processed"]) == ("stopped", 2, 2), dict(job)
        assert conn.execute("SELECT COUNT(*) FROM links WHERE status='pending'").fetchone()[0] == 8
        assert conn.execute("SELECT COUNT(*) FROM download_attempts WHERE status='pending' AND finished_at IS NOT NULL").fetchone()[0] == 8
    restored = SidecarDownloadManager()
    assert restored.restore_failure_guard()
    assert restored.failure_guard_consecutive == 2
    assert restored.failure_guard_kind == "risk_control"
    assert not restored.start(8, manual=False)["ok"]
    with patch.object(restored, "start") as restart:
        restored.failure_guard_until = 0
        restored._auto_resume_after_guard()
        restart.assert_called_once()
        assert restart.call_args.kwargs["retry_failed"] is False
''')

    def test_risk_and_ordinary_failure_thresholds_are_independent(self):
        self.run_isolated(r'''
from unittest.mock import patch
from manager_core.database import init_db, set_setting
from manager_core.download_supervisor import SidecarDownloadManager

init_db()
manager = SidecarDownloadManager()
set_setting("failure_guard_threshold", "10")
assert manager._record_failure_guard_outcome(0, 1, risk_count=1)
assert manager.failure_guard_consecutive == 1
assert manager._record_failure_guard_outcome(1, 1, risk_count=1)
assert manager.failure_guard_consecutive == 0
assert not manager._record_failure_guard_outcome(0, 9)
assert manager._record_failure_guard_outcome(0, 1)
with patch.object(manager, "_schedule_auto_resume", return_value=1), patch("manager_core.download_guard.update_job") as update:
    manager._enter_failure_guard(1, 8, 0, None, True)
    reason = update.call_args.kwargs["message"]
    assert "连续 10 次" in reason and "平台保护" not in reason
set_setting("failure_guard_threshold", "0")
assert not manager._record_failure_guard_outcome(0, 1, risk_count=1)
''')
