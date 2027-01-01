"""Provider deadlines and upload boundaries, independent of app assembly."""

import base64
import os
import unittest
from threading import Event
from time import monotonic
from unittest.mock import patch

from fastapi import HTTPException

from app import pyq_extract as extract
from app import pyq_workers as workers


class Limits(unittest.TestCase):
    def test_caps_and_invalid_settings(self):
        for name in ('PYQ_VISION_CONCURRENCY', 'PYQ_MATCH_CONCURRENCY'):
            for value in ('', '0', '-3', 'no', '2000', '2'):
                with patch.dict(os.environ, {name: value}):
                    limit = workers.concurrency(name)
                    self.assertGreaterEqual(limit, 1)
                    self.assertLessEqual(limit, 4 if 'VISION' in name else 8)
                    if value == '2':
                        self.assertEqual(limit, 2)

    def test_deadline_returns_completed_results_without_joining_stalled_workers(self):
        release = Event()
        finished = Event()

        def process(index):
            if index == 0:
                release.wait(3)
                finished.set()
            return index

        try:
            result = workers.ordered_map(process, [0, 1, 2], 2, monotonic() + 0.3)
            self.assertFalse(finished.is_set())
            self.assertEqual(result, [None, 1, 2])
        finally:
            release.set()
        self.assertTrue(finished.wait(2))
        self.assertEqual(result, [None, 1, 2])

    def test_expired_budget_starts_nothing(self):
        self.assertEqual(workers.ordered_map(self.fail, [1, 2], 1, monotonic() - 1), [None, None])

    def test_oversize_and_invalid_files(self):
        for encoded in ('!', 'data:image/png;base64,', 'AA==',
                        base64.b64encode(b'a' * (7 * 1024 * 1024 + 1)).decode()):
            with self.assertRaises(HTTPException) as error:
                extract.decode('paper.txt', 'text/plain', encoded)
            self.assertEqual(error.exception.status_code, 400)
