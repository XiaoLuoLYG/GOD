"""Run the parallel work in one phase of a simulation step."""

import asyncio
from collections.abc import Awaitable


async def run_step_tasks(*steps: Awaitable[object]) -> None:
    # gather propagates the first error while its other tasks keep running.
    # Drain those tasks before the caller can close or replace the session.
    tasks = [asyncio.ensure_future(step) for step in steps]
    try:
        await asyncio.gather(*tasks)
    except (Exception, asyncio.CancelledError):
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise
