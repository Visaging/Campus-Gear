"""Bound synchronous provider work across requests and within each upload."""

from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from time import monotonic
from typing import Callable, TypeVar

from . import ai
from .config import concurrency

T = TypeVar('T')
R = TypeVar('R')

# One request budget, not a fresh provider timeout for every paper and question.
# Allows two 24s image stages (syllabus, papers) with a short matching tail.
UPLOAD_SECONDS = 52
MATCH_SECONDS = 18

# Shared pools also bound work still finishing after a request has timed out.
VISION = ThreadPoolExecutor(max_workers=concurrency('PYQ_VISION_CONCURRENCY'), thread_name_prefix='pyq-read')
MATCH = ThreadPoolExecutor(max_workers=concurrency('PYQ_MATCH_CONCURRENCY'), thread_name_prefix='pyq-match')


def ordered_map(fn: Callable[[T], R], items: list[T], limit: int, deadline: float,
                pool: ThreadPoolExecutor = VISION) -> list[R | None]:
    """Run a sliding window of read-only calls. None denotes unfinished work."""
    results: list[R | None] = [None] * len(items)
    pending = {}
    index = 0

    def run(item: T) -> R | None:
        if monotonic() >= deadline:
            return None
        token = ai.generation_deadline.set(deadline)
        try:
            return fn(item)
        finally:
            ai.generation_deadline.reset(token)

    try:
        while index < len(items) or pending:
            if monotonic() >= deadline:
                break
            while index < len(items) and len(pending) < limit:
                pending[pool.submit(run, items[index])] = index
                index += 1
            done, _ = wait(pending, timeout=max(0, deadline - monotonic()), return_when=FIRST_COMPLETED)
            if not done:
                break
            for future in done:
                results[pending.pop(future)] = future.result()
    finally:
        for future in pending:
            future.cancel()
    return results
