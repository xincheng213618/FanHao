"""纯 Python 的后台下载任务模型，不依赖 FastAPI。

将 job 生命周期从 HTTP 层解耦，便于被 CLI 以外的入口复用（如未来的 MCP server）。
"""

from __future__ import annotations

import asyncio
import time
import uuid
from datetime import datetime, timezone
import inspect
from typing import Any, Awaitable, Callable, Dict, List, Optional


def _now_iso() -> str:
    # 统一使用 timezone-aware UTC ISO-8601 字符串
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class JobStatus:
    PENDING = "pending"
    RUNNING = "running"
    SUCCESS = "success"
    FAILED = "failed"

    TERMINAL = frozenset({SUCCESS, FAILED})


class DownloadJob:
    def __init__(self, job_id: str, url: str, *, request_id: Optional[str] = None):
        self.job_id = job_id
        self.url = url
        self.request_id = request_id
        self.status = JobStatus.PENDING
        self.created_at = _now_iso()
        self.started_at: Optional[str] = None
        self.finished_at: Optional[str] = None
        # 单调时钟时间戳，用于 TTL / LRU 剪裁（不受系统时钟跳变影响）
        self.finished_monotonic: Optional[float] = None
        self.total = 0
        self.success = 0
        self.failed = 0
        self.skipped = 0
        self.error: Optional[str] = None
        self.records: List[Dict[str, Any]] = []
        self.records_truncated = 0
        self.phase = "等待开始"
        self.detail = ""
        self.item_total = 0
        self.item_completed = 0
        self.bytes_downloaded = 0
        self.bytes_total: Optional[int] = None
        self.speed_bytes_per_second = 0.0
        self.current_file = ""
        self.progress_updated_at: Optional[str] = None
        self._task: Optional[asyncio.Task] = None

    def update_progress(self, **values: Any) -> None:
        for key, value in values.items():
            if hasattr(self, key):
                setattr(self, key, value)
        self.progress_updated_at = _now_iso()

    def to_dict(self) -> Dict[str, Any]:
        return {
            "job_id": self.job_id,
            "url": self.url,
            **({"request_id": self.request_id} if self.request_id is not None else {}),
            "status": self.status,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "total": self.total,
            "success": self.success,
            "failed": self.failed,
            "skipped": self.skipped,
            "error": self.error,
            "records": self.records,
            "records_truncated": self.records_truncated,
            "progress": {
                "phase": self.phase,
                "detail": self.detail,
                "item_total": self.item_total,
                "item_completed": self.item_completed,
                "bytes_downloaded": self.bytes_downloaded,
                "bytes_total": self.bytes_total,
                "speed_bytes_per_second": self.speed_bytes_per_second,
                "current_file": self.current_file,
                "updated_at": self.progress_updated_at,
            },
        }


class ServerProgressReporter:
    """Expose downloader progress through the sidecar job endpoint."""

    def __init__(self, job: DownloadJob):
        self.job = job

    def update_step(self, step: str, detail: str = "") -> None:
        self.job.update_progress(phase=str(step or "处理中"), detail=str(detail or ""))

    def set_item_total(self, total: int, detail: str = "") -> None:
        self.job.update_progress(item_total=max(0, int(total)), detail=str(detail or ""))

    def advance_item(self, status: str, detail: str = "") -> None:
        completed = min(self.job.item_total or self.job.item_completed + 1, self.job.item_completed + 1)
        self.job.update_progress(
            item_completed=completed,
            phase="完成" if status == "success" else str(status or "处理中"),
            detail=str(detail or ""),
        )

    def on_transfer(self, progress: Dict[str, Any]) -> None:
        self.job.update_progress(
            bytes_downloaded=max(0, int(progress.get("bytes_downloaded") or 0)),
            bytes_total=(
                max(0, int(progress["bytes_total"]))
                if progress.get("bytes_total") is not None
                else None
            ),
            speed_bytes_per_second=max(
                0.0, float(progress.get("speed_bytes_per_second") or 0.0)
            ),
            current_file=str(progress.get("current_file") or ""),
        )


class JobManager:
    """内存 job 存储 + 并发执行器，带 TTL + 容量上限。

    不做持久化——进程重启就丢失——因为当前目标只是暴露 HTTP 接口。
    如需持久化可以后续在此加一层 SQLite。

    剪裁策略：
    - 每次 submit 前先剪裁一次：
        a. 丢弃 finished_monotonic 超过 job_ttl_seconds 的终态 job；
        b. 若剩余总数仍超过 max_jobs，按 finished_monotonic 升序淘汰最老的终态 job；
        c. in-flight（pending/running）job 永不淘汰。
    """

    DEFAULT_MAX_JOBS = 500
    DEFAULT_JOB_TTL_SECONDS = 24 * 3600  # 24 小时

    def __init__(
        self,
        executor: Callable[[str], Awaitable[Dict[str, Any]]],
        *,
        max_concurrency: int = 2,
        max_jobs: int = DEFAULT_MAX_JOBS,
        job_ttl_seconds: float = DEFAULT_JOB_TTL_SECONDS,
        progress_reporter_factory: Optional[Callable[[DownloadJob], Any]] = None,
    ):
        self.executor = executor
        self._jobs: Dict[str, DownloadJob] = {}
        self._semaphore = asyncio.Semaphore(max(1, max_concurrency))
        self._lock = asyncio.Lock()
        self.max_jobs = max(1, int(max_jobs))
        self.job_ttl_seconds = max(0.0, float(job_ttl_seconds))
        self.progress_reporter_factory = progress_reporter_factory

    async def submit(self, url: str, *, request_id: Optional[str] = None) -> DownloadJob:
        job_id = uuid.uuid4().hex[:12]
        job = DownloadJob(job_id=job_id, url=url, request_id=request_id)
        async with self._lock:
            self._prune_locked()
            self._jobs[job_id] = job
        # 异步调度，立即返回 job 给调用方
        job._task = asyncio.create_task(self._run(job))
        return job

    def _prune_locked(self) -> None:
        """持锁内调用：按 TTL + 容量上限剪裁终态 job。"""
        now = time.monotonic()

        # 1) TTL
        if self.job_ttl_seconds > 0:
            expired_ids = [
                jid
                for jid, j in self._jobs.items()
                if j.status in JobStatus.TERMINAL
                and j.finished_monotonic is not None
                and (now - j.finished_monotonic) > self.job_ttl_seconds
            ]
            for jid in expired_ids:
                self._jobs.pop(jid, None)

        # 2) 容量上限：只淘汰终态 job，保留 in-flight
        if len(self._jobs) < self.max_jobs:
            return
        terminal_jobs = [
            (j.finished_monotonic or 0.0, jid)
            for jid, j in self._jobs.items()
            if j.status in JobStatus.TERMINAL
        ]
        terminal_jobs.sort(key=lambda pair: pair[0])
        overflow = len(self._jobs) - self.max_jobs + 1  # +1 是为新 job 腾位
        for _, jid in terminal_jobs[:overflow]:
            self._jobs.pop(jid, None)

    async def _run(self, job: DownloadJob) -> None:
        async with self._semaphore:
            job.status = JobStatus.RUNNING
            job.started_at = _now_iso()
            try:
                reporter = (
                    self.progress_reporter_factory(job)
                    if self.progress_reporter_factory is not None
                    else None
                )
                accepts_reporter = False
                if reporter is not None:
                    try:
                        inspect.signature(self.executor).bind(job.url, reporter)
                        accepts_reporter = True
                    except (TypeError, ValueError):
                        pass
                counts = (
                    await self.executor(job.url, reporter)
                    if accepts_reporter
                    else await self.executor(job.url)
                )
                job.total = int(counts.get("total", 0))
                job.success = int(counts.get("success", 0))
                job.failed = int(counts.get("failed", 0))
                job.skipped = int(counts.get("skipped", 0))
                job.error = str(counts.get("error") or "") or None
                records = counts.get("records")
                job.records = [
                    record for record in records if isinstance(record, dict)
                ] if isinstance(records, list) else []
                job.records_truncated = int(counts.get("records_truncated", 0) or 0)
                # 只要跑完就是 success；具体成功/失败个数通过字段区分
                job.status = JobStatus.SUCCESS if job.failed == 0 else JobStatus.FAILED
                if job.status == JobStatus.FAILED and not job.error:
                    job.error = (
                        f"Download finished with failed={job.failed}, "
                        f"success={job.success}, skipped={job.skipped}"
                    )
            except Exception as exc:
                job.status = JobStatus.FAILED
                job.error = f"{type(exc).__name__}: {exc}"
            finally:
                job.finished_at = _now_iso()
                job.finished_monotonic = time.monotonic()

    async def get(self, job_id: str) -> Optional[DownloadJob]:
        async with self._lock:
            return self._jobs.get(job_id)

    async def list_jobs(self) -> List[DownloadJob]:
        async with self._lock:
            return list(self._jobs.values())

    async def shutdown(self) -> None:
        """等待所有 pending/running 任务结束。"""
        tasks = [j._task for j in self._jobs.values() if j._task is not None]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
