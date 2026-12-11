import asyncio
from typing import Any, Callable, List

from utils.logger import setup_logger

logger = setup_logger("QueueManager")


class QueueManager:
    def __init__(self, max_workers: int = 5):
        self.max_workers = max_workers
        self.semaphore = asyncio.Semaphore(max_workers)

    async def download_batch(self, download_func: Callable, items: List[Any]) -> List[Any]:
        async def _download_wrapper(item):
            async with self.semaphore:
                try:
                    return await download_func(item)
                except Exception:
                    logger.exception("Download failed for item: %r", item)
                    raise

        return await asyncio.gather(
            *[_download_wrapper(item) for item in items], return_exceptions=True
        )
