import asyncio

import pytest

from control.queue_manager import QueueManager


@pytest.mark.asyncio
async def test_download_batch_returns_results_in_order():
    qm = QueueManager(max_workers=3)

    async def echo(item):
        return {"status": "success", "item": item}

    items = ["a", "b", "c"]
    results = await qm.download_batch(echo, items)
    assert [r["item"] for r in results] == ["a", "b", "c"]
    assert all(r["status"] == "success" for r in results)


@pytest.mark.asyncio
async def test_download_batch_surfaces_exceptions_alongside_successes():
    # When one item raises, the other items must still complete and the
    # exception must be observable in the results list.
    qm = QueueManager(max_workers=3)

    async def maybe_fail(item):
        if item == "bad":
            raise ValueError(f"bad item: {item}")
        return {"status": "success", "item": item}

    results = await qm.download_batch(maybe_fail, ["a", "bad", "c"])

    assert isinstance(results[0], dict) and results[0]["status"] == "success"
    assert isinstance(results[1], ValueError)
    assert "bad item: bad" in str(results[1])
    assert isinstance(results[2], dict) and results[2]["status"] == "success"


@pytest.mark.asyncio
async def test_download_batch_respects_concurrency_cap():
    qm = QueueManager(max_workers=2)
    in_flight = 0
    peak = 0

    async def slow(_item):
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0)
        in_flight -= 1
        return {"status": "success"}

    await qm.download_batch(slow, list(range(8)))

    assert peak == 2, f"peak concurrency was {peak}, expected 2"
