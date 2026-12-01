"""Sidecar process lifecycle, submission, and polling behavior."""

from __future__ import annotations

import os
import sqlite3
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

from .common import elapsed_ms, normalize_proxy, now_iso, row_text, tail_text
from .config import DEFAULT_OUTPUT_DIR, GALLERY_MUSIC_INTENT, LOG_DIR, QUALITY_UPGRADE_INTENT
from .database import add_event, db, failure_guard_threshold, is_antibot_error, setting
from .domain_manifest import download_record_hash, existing_downloaded_work, manifest_has
from .downloader_client import downloader_command, free_port, sidecar_json, write_sidecar_config
from .runtime import download_timing


def completed_record_from_state(state: dict, aweme_id: str) -> dict | None:
    records = state.get("records")
    if not isinstance(records, list):
        return None
    target = str(aweme_id or "")
    for record in reversed(records):
        if isinstance(record, dict) and str(record.get("aweme_id") or "") == target:
            return record
    return None


class SidecarRuntimeMixin:
    def _start_download_attempt(
        self,
        job_id: int,
        sidecar_job_id: str,
        link: sqlite3.Row,
    ) -> None:
        with db() as conn:
            conn.execute(
                """
                INSERT INTO download_attempts(
                  aweme_id, link_id, profile_id, job_id, sidecar_job_id,
                  status, started_at
                )
                VALUES(?, ?, ?, ?, ?, 'running', ?)
                """,
                (
                    str(link["aweme_id"]),
                    int(link["id"]),
                    int(link["profile_id"]) if link["profile_id"] is not None else None,
                    int(job_id),
                    sidecar_job_id,
                    now_iso(),
                ),
            )

    def _finish_download_attempt(
        self,
        sidecar_job_id: str,
        status: str,
        *,
        error: str = "",
        record: dict | None = None,
    ) -> None:
        record_hash = download_record_hash(record) if record else None
        with db() as conn:
            conn.execute(
                """
                UPDATE download_attempts SET
                  status=?, error=?, finished_at=?, record_hash=?
                WHERE id=(
                  SELECT id FROM download_attempts
                  WHERE sidecar_job_id=?
                  ORDER BY id DESC
                  LIMIT 1
                )
                """,
                (
                    status,
                    error[:2000] or None,
                    now_iso(),
                    record_hash,
                    sidecar_job_id,
                ),
            )

    def _ensure_sidecar(self, output_dir: str, concurrency: int) -> int:
        proxy = normalize_proxy(setting("download_proxy", ""))
        signature = (str(Path(output_dir).resolve()), concurrency, proxy)
        with self.lock:
            proc = self.sidecar_proc
            port = self.sidecar_port
            if proc is not None and proc.poll() is None and port and self.sidecar_signature == signature:
                download_timing("sidecar_reuse", port=port, concurrency=concurrency, output_dir=output_dir, proxy=proxy)
                return port

        download_timing("sidecar_restart_needed", concurrency=concurrency, output_dir=output_dir, proxy=proxy)
        self._stop_sidecar_process()
        port = self._start_sidecar(output_dir, concurrency)
        with self.lock:
            self.sidecar_signature = signature
        return port

    def probe_aweme_detail(self, aweme_id: str) -> dict[str, Any]:
        """Run a read-only detail probe without clearing the download guard."""

        text = str(aweme_id or "").strip()
        if not (8 <= len(text) <= 32 and text.isdigit()):
            return {"ok": False, "message": "没有可用于测试的有效作品 ID"}
        with self.lock:
            if self.active:
                return {
                    "ok": False,
                    "kind": "busy",
                    "message": "自动下载正在运行，无需单独测试接口",
                    "diagnostic": {
                        "outcome": "not_tested",
                        "rule": "runtime.busy",
                        "label": "自动下载运行中",
                        "detail": "当前监听器正在占用下载 Sidecar，本次没有向抖音发起测试请求。",
                        "action": "无需处理；发生异常保护暂停后，再用测试按钮验证新的 VPN、代理或 Cookie。",
                    },
                }
            proc = self.sidecar_proc
            port = self.sidecar_port
            reuse_existing = proc is not None and proc.poll() is None and bool(port)

        started_here = not reuse_existing
        try:
            if not reuse_existing:
                output_dir = setting("output_dir", str(DEFAULT_OUTPUT_DIR))
                port = self._ensure_sidecar(output_dir, 1)
            return sidecar_json(
                int(port),
                "POST",
                "/api/v1/probe/detail",
                {"aweme_id": text},
                timeout_seconds=40,
            )
        except Exception as exc:
            return {
                "ok": False,
                "message": f"接口测试未完成：{exc}",
                "endpoint": "/aweme/v1/web/aweme/detail/",
                "aweme_id": text,
            }
        finally:
            if started_here:
                self._stop_sidecar_process()

    def _start_sidecar(self, output_dir: str, concurrency: int) -> int:
        config_path = write_sidecar_config(output_dir, concurrency)
        port = free_port()
        command, downloader_cwd = downloader_command(
            [
                "--serve",
                "--config",
                str(config_path),
                "--serve-host",
                "127.0.0.1",
                "--serve-port",
                str(port),
            ]
        )
        stamp = int(time.time())
        started = time.monotonic()
        log_path = LOG_DIR / f"sidecar-{stamp}.log"
        err_path = LOG_DIR / f"sidecar-{stamp}.err.log"
        env = os.environ.copy()
        env.update(
            {
                "PYTHONUTF8": "1",
                "PYTHONIOENCODING": "utf-8:replace",
                "PYTHONLEGACYWINDOWSSTDIO": "0",
                "DOUYIN_TIMING_DIR": str(LOG_DIR),
            }
        )
        download_timing(
            "sidecar_start_begin",
            port=port,
            concurrency=concurrency,
            output_dir=output_dir,
            config_path=str(config_path),
        )
        stdout = log_path.open("ab")
        stderr = err_path.open("ab")
        try:
            proc = subprocess.Popen(
                command,
                cwd=str(downloader_cwd),
                stdout=stdout,
                stderr=stderr,
                env=env,
            )
        finally:
            stdout.close()
            stderr.close()

        with self.lock:
            self.sidecar_proc = proc
            self.sidecar_port = port
        try:
            deadline = time.time() + 30
            while time.time() < deadline:
                if proc.poll() is not None:
                    raise RuntimeError(f"sidecar 启动失败，退出码 {proc.returncode}: {tail_text(err_path, 1200)}")
                try:
                    sidecar_json(port, "GET", "/api/v1/health")
                    proxy_text = f"，代理 {normalize_proxy(setting('download_proxy', ''))}" if normalize_proxy(setting("download_proxy", "")) else ""
                    add_event("info", f"sidecar 已启动：端口 {port}，并发 {concurrency}{proxy_text}")
                    download_timing(
                        "sidecar_start_ready",
                        port=port,
                        concurrency=concurrency,
                        output_dir=output_dir,
                        startup_ms=elapsed_ms(started),
                    )
                    return port
                except Exception:
                    time.sleep(0.5)
            raise RuntimeError(f"sidecar 启动超时: {tail_text(err_path, 1200)}")
        except Exception:
            self._stop_sidecar_process()
            raise

    def _submit_links(
        self,
        job_id: int,
        port: int,
        links: list[sqlite3.Row],
        output_dir: str,
        active: dict[str, sqlite3.Row],
    ) -> tuple[int, int, int]:
        processed = success = failed = 0
        for link in links:
            download_intent = row_text(link, "download_intent")
            music_backfill = download_intent == GALLERY_MUSIC_INTENT
            forced_redownload = download_intent in {GALLERY_MUSIC_INTENT, QUALITY_UPGRADE_INTENT}
            submit_started = time.monotonic()
            download_timing(
                "submit_begin",
                job_id=job_id,
                link_id=link["id"],
                profile_id=link["profile_id"],
                aweme_id=link["aweme_id"],
                url=link["url"],
                active_before=len(active),
            )
            if self.stop_event.is_set():
                self._mark_pending(link, "下载被停止，等待下次继续")
                download_timing(
                    "submit_cancelled",
                    job_id=job_id,
                    link_id=link["id"],
                    aweme_id=link["aweme_id"],
                    elapsed_ms=elapsed_ms(submit_started),
                )
                continue
            if not forced_redownload and manifest_has(output_dir, link["aweme_id"]):
                reused = self._mark_downloaded(
                    link,
                    output_dir,
                    "复用当前主页已有文件",
                    verify_reused=True,
                    continue_download=True,
                )
                if reused:
                    download_timing(
                        "skip_manifest",
                        job_id=job_id,
                        link_id=link["id"],
                        profile_id=link["profile_id"],
                        aweme_id=link["aweme_id"],
                        elapsed_ms=elapsed_ms(submit_started),
                    )
                    processed += 1
                    success += 1
                    continue
                forced_redownload = True
                download_timing(
                    "reuse_requires_redownload",
                    job_id=job_id,
                    link_id=link["id"],
                    profile_id=link["profile_id"],
                    aweme_id=link["aweme_id"],
                    source="manifest",
                    elapsed_ms=elapsed_ms(submit_started),
                )
            existing = None if forced_redownload else existing_downloaded_work(link["aweme_id"], link["id"])
            if existing:
                reused = self._mark_downloaded(
                    link,
                    existing["output_dir"],
                    f"复用已下载文件 #{existing['source_link_id']}",
                    existing["record"],
                    verify_reused=True,
                    continue_download=True,
                )
                if reused:
                    download_timing(
                        "reuse_downloaded",
                        job_id=job_id,
                        link_id=link["id"],
                        profile_id=link["profile_id"],
                        aweme_id=link["aweme_id"],
                        source_link_id=existing["source_link_id"],
                        source_profile_id=existing["source_profile_id"],
                        elapsed_ms=elapsed_ms(submit_started),
                    )
                    processed += 1
                    success += 1
                    continue
                forced_redownload = True
                download_timing(
                    "reuse_requires_redownload",
                    job_id=job_id,
                    link_id=link["id"],
                    profile_id=link["profile_id"],
                    aweme_id=link["aweme_id"],
                    source="downloaded_link",
                    source_link_id=existing["source_link_id"],
                    elapsed_ms=elapsed_ms(submit_started),
                )
            try:
                sidecar_job_id, recovery_error = self._submit_sidecar_request(port, link["url"])
            except Exception as exc:
                if not forced_redownload and manifest_has(output_dir, link["aweme_id"]):
                    reused = self._mark_downloaded(
                        link,
                        output_dir,
                        "提交超时后复用当前主页已有文件",
                        verify_reused=True,
                    )
                    if not reused:
                        download_timing(
                            "submit_timeout_reuse_requeued",
                            job_id=job_id,
                            link_id=link["id"],
                            profile_id=link["profile_id"],
                            aweme_id=link["aweme_id"],
                            error=str(exc)[:500],
                            elapsed_ms=elapsed_ms(submit_started),
                        )
                        continue
                    download_timing(
                        "submit_timeout_manifest_found",
                        job_id=job_id,
                        link_id=link["id"],
                        profile_id=link["profile_id"],
                        aweme_id=link["aweme_id"],
                        error=str(exc)[:500],
                        elapsed_ms=elapsed_ms(submit_started),
                    )
                    processed += 1
                    success += 1
                    continue
                existing = None if forced_redownload else existing_downloaded_work(link["aweme_id"], link["id"])
                if existing:
                    reused = self._mark_downloaded(
                        link,
                        existing["output_dir"],
                        f"提交超时后复用已下载文件 #{existing['source_link_id']}",
                        existing["record"],
                        verify_reused=True,
                    )
                    if not reused:
                        download_timing(
                            "submit_timeout_reuse_requeued",
                            job_id=job_id,
                            link_id=link["id"],
                            profile_id=link["profile_id"],
                            aweme_id=link["aweme_id"],
                            source_link_id=existing["source_link_id"],
                            error=str(exc)[:500],
                            elapsed_ms=elapsed_ms(submit_started),
                        )
                        continue
                    download_timing(
                        "submit_timeout_reuse_downloaded",
                        job_id=job_id,
                        link_id=link["id"],
                        profile_id=link["profile_id"],
                        aweme_id=link["aweme_id"],
                        source_link_id=existing["source_link_id"],
                        source_profile_id=existing["source_profile_id"],
                        error=str(exc)[:500],
                        elapsed_ms=elapsed_ms(submit_started),
                    )
                    processed += 1
                    success += 1
                    continue
                self._mark_failed(link, f"提交 sidecar 任务失败：{exc}")
                download_timing(
                    "submit_failed",
                    job_id=job_id,
                    link_id=link["id"],
                    profile_id=link["profile_id"],
                    aweme_id=link["aweme_id"],
                    error=str(exc)[:1000],
                    elapsed_ms=elapsed_ms(submit_started),
                )
                processed += 1
                failed += 1
                continue

            recovered = recovery_error is not None
            active[sidecar_job_id] = link
            with self.lock:
                self.active_jobs[sidecar_job_id] = link
                self.active_job_started[sidecar_job_id] = time.monotonic()
                self.active_job_progress[sidecar_job_id] = {
                    "phase": "恢复下载任务" if recovered else "提交下载任务",
                    "detail": str(link["aweme_id"] or ""),
                }
            self._start_download_attempt(job_id, sidecar_job_id, link)
            if recovered:
                add_event("warn", f"{link['aweme_id']} 未收到 sidecar 提交回执，已找回本次任务")
            download_timing(
                "submit_recovered" if recovered else "submit_ok",
                job_id=job_id,
                sidecar_job_id=sidecar_job_id,
                link_id=link["id"],
                profile_id=link["profile_id"],
                aweme_id=link["aweme_id"],
                submit_ms=elapsed_ms(submit_started),
                active_after=len(active),
                **({"error": recovery_error[:500]} if recovery_error is not None else {}),
            )
        return processed, success, failed

    def _submit_sidecar_request(self, port: int, url: str) -> tuple[str, str | None]:
        request_id = uuid.uuid4().hex
        try:
            response = sidecar_json(
                port, "POST", "/api/v1/download", {"url": url, "request_id": request_id}
            )
            job_id = response.get("job_id")
            if not isinstance(job_id, str) or not job_id.strip() or response.get("url", url) != url:
                raise ValueError("sidecar 返回了无效的下载任务回执")
            return job_id, None
        except Exception as error:
            job_id = self._recover_sidecar_submission(port, url, request_id)
            if job_id is None:
                raise
            return job_id, str(error)

    def _recover_sidecar_submission(
        self,
        port: int,
        url: str,
        request_id: str,
    ) -> str | None:
        try:
            payload = sidecar_json(port, "GET", f"/api/v1/jobs?request_id={request_id}")
        except Exception:
            return None
        jobs = payload.get("jobs") if isinstance(payload, dict) else None
        if not isinstance(jobs, list):
            return None
        matches = [
            job["job_id"]
            for job in jobs
            if isinstance(job, dict)
            and job.get("request_id") == request_id
            and job.get("url") == url
            and job.get("status") in ("pending", "running", "success", "failed")
            and isinstance(job.get("job_id"), str)
            and job["job_id"].strip()
        ]
        return matches[0] if len(matches) == 1 else None

    def _poll_active_sidecar_jobs(
        self,
        job_id: int,
        port: int,
        active: dict[str, sqlite3.Row],
        output_dir: str,
    ) -> tuple[int, int, int, bool]:
        """Return processed, successful and failed counts, plus whether any link became terminal."""
        processed = success = failed = 0
        settled = False
        for sidecar_job_id, link in list(active.items()):
            try:
                state = sidecar_json(port, "GET", f"/api/v1/jobs/{sidecar_job_id}")
            except Exception:
                continue
            progress = state.get("progress")
            if isinstance(progress, dict):
                with self.lock:
                    if sidecar_job_id in self.active_jobs:
                        self.active_job_progress[sidecar_job_id] = dict(progress)
            status = str(state.get("status") or "")
            if status not in {"success", "failed"}:
                continue
            completed_record = completed_record_from_state(state, str(link["aweme_id"]))
            active.pop(sidecar_job_id, None)
            with self.lock:
                self.active_jobs.pop(sidecar_job_id, None)
                started = self.active_job_started.pop(sidecar_job_id, None)
                self.active_job_progress.pop(sidecar_job_id, None)
            sidecar_elapsed = elapsed_ms(started)
            if status == "success" and (
                int(state.get("success") or 0) > 0
                or completed_record is not None
                or manifest_has(output_dir, link["aweme_id"])
            ):
                mark_started = time.monotonic()
                marked_downloaded = self._mark_downloaded(
                    link,
                    output_dir,
                    "",
                    record=completed_record,
                )
                download_timing(
                    "sidecar_job_done",
                    job_id=job_id,
                    sidecar_job_id=sidecar_job_id,
                    link_id=link["id"],
                    profile_id=link["profile_id"],
                    aweme_id=link["aweme_id"],
                    status=status,
                    sidecar_total=state.get("total"),
                    sidecar_success=state.get("success"),
                    sidecar_failed=state.get("failed"),
                    sidecar_skipped=state.get("skipped"),
                    sidecar_elapsed_ms=sidecar_elapsed,
                    mark_ms=elapsed_ms(mark_started),
                    marked_downloaded=marked_downloaded,
                )
                if marked_downloaded:
                    self._finish_download_attempt(
                        sidecar_job_id,
                        "downloaded",
                        record=completed_record,
                    )
                    success += 1
                    processed += 1
                    settled = True
                else:
                    self._finish_download_attempt(
                        sidecar_job_id,
                        "requeued",
                        error="下载结果未通过本地质量校验",
                        record=completed_record,
                    )
            else:
                error = state.get("error") or f"sidecar job {status}: {state}"
                error_text = str(error)
                anti_bot = is_antibot_error(error_text)
                if anti_bot:
                    self._mark_pending(link, f"详情接口疑似风控，等待换 IP 或冷却后重试：{error_text[:500]}")
                    with self.lock:
                        self.failure_guard_consecutive = max(
                            self.failure_guard_consecutive,
                            max(0, failure_guard_threshold() - 1),
                        )
                    add_event("warn", f"{link['aweme_id']} 详情接口疑似风控，已转回待下载")
                else:
                    self._mark_failed(link, error_text)
                    settled = True
                self._finish_download_attempt(
                    sidecar_job_id,
                    "pending" if anti_bot else "failed",
                    error=error_text,
                    record=completed_record,
                )
                download_timing(
                    "sidecar_job_done",
                    job_id=job_id,
                    sidecar_job_id=sidecar_job_id,
                    link_id=link["id"],
                    profile_id=link["profile_id"],
                    aweme_id=link["aweme_id"],
                    status=status,
                    sidecar_total=state.get("total"),
                    sidecar_success=state.get("success"),
                    sidecar_failed=state.get("failed"),
                    sidecar_skipped=state.get("skipped"),
                    sidecar_elapsed_ms=sidecar_elapsed,
                    error=error_text[:1000],
                    anti_bot=anti_bot,
                )
                failed += 1
                processed += 1
        return processed, success, failed, settled

    def _job_status(self, job_id: int) -> str | None:
        with db() as conn:
            row = conn.execute("SELECT status FROM jobs WHERE id=?", (job_id,)).fetchone()
            return row["status"] if row else None

    def _raise_if_sidecar_exited(self) -> None:
        with self.lock:
            proc = self.sidecar_proc
        if proc is not None and proc.poll() is not None:
            raise RuntimeError(f"sidecar 已退出，退出码 {proc.returncode}")

    def _reset_active_jobs(self, message: str) -> None:
        with self.lock:
            links = list(self.active_jobs.values())
            self.active_jobs.clear()
            self.active_job_started.clear()
            self.active_job_progress.clear()
        for link in links:
            self._mark_pending(link, message)

    def _stop_sidecar_process(self) -> None:
        with self.lock:
            proc = self.sidecar_proc
            self.sidecar_proc = None
            self.sidecar_port = None
            self.sidecar_signature = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=8)
            except Exception:
                try:
                    proc.kill()
                except OSError:
                    pass
