import asyncio
import random
import time


class RateLimiter:
    def __init__(self, max_per_second: float = 2):
        if max_per_second <= 0:
            max_per_second = 2
        self.max_per_second = max_per_second
        self.min_interval = 1.0 / max_per_second
        self.last_request = float("-inf")
        self._not_before = 0.0
        self._lock = asyncio.Lock()

    def defer(self, seconds: float) -> None:
        """Extend the shared pause, including for callers already waiting on this loop."""
        self._not_before = max(self._not_before, time.monotonic() + seconds)

    async def acquire(self):
        async with self._lock:
            # Never bank unused slots. Recheck after sleep in case another request
            # received a refusal while this caller was waiting.
            due = max(time.monotonic(), self.last_request + self.min_interval)
            due += random.uniform(0, 0.5)
            while (delay := max(due, self._not_before) - time.monotonic()) > 0:
                await asyncio.sleep(delay)
            self.last_request = time.monotonic()
