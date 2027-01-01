"""Offline PYQ regressions through the real workers and model iterators."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from time import monotonic
from unittest.mock import patch

import requests

from app import ai, pyq_extract as extract, pyq_match, pyq_workers as workers
from tests.test_ai_providers import ProviderCase, chat, google, response


QUESTION = extract.Question('Explain Dijkstra.')
TOPICS = ['Graphs', 'Trees']
VALID = {'topic_name': 'tREES', 'confidence': 0.91, 'out_of_syllabus': False}
IMAGE = extract.Document('scan.png', 'image/png', raw=b'photo')


class Deadlines(ProviderCase):
    def setUp(self):
        super().setUp()
        # Start near the end of an upload. Advance only provider time so the
        # caller can collect the worker result without racing a zero-time wait.
        self.deadline = workers.UPLOAD_SECONDS
        now = self.deadline - 2.0
        for module in (workers, pyq_match):
            self.enterContext(patch.object(module, 'monotonic', return_value=now))
        self.clock = self.enterContext(patch.object(ai, 'monotonic', return_value=now))

    def assert_timeouts_within(self, *remaining):
        self.assertEqual(self.post.call_count, len(remaining))
        for call, cap in zip(self.post.call_args_list, remaining):
            self.assertTrue(0 < call.kwargs['timeout'] <= cap, call.kwargs['timeout'])

    def test_expired_match_does_not_retry_openrouter_or_start_gemini(self):
        def expire(*args, **kwargs):
            self.clock.return_value = self.deadline
            raise requests.Timeout()

        self.post.side_effect = expire
        result = pyq_match.match([QUESTION], TOPICS, self.deadline)
        self.assert_timeouts_within(2)
        self.assertEqual(result, [extract.Question(QUESTION.text, topic='Graphs', confidence=0.5)])

    def test_queued_match_has_only_the_remaining_matching_window(self):
        self.clock.return_value += workers.MATCH_SECONDS - 1
        self.post.side_effect = [chat(json.dumps(VALID))]
        result = pyq_match.match([QUESTION], TOPICS, self.deadline + workers.MATCH_SECONDS)
        self.assertEqual(result[0].topic, 'Trees')
        self.assert_timeouts_within(1)

    def test_syllabus_image_timeout_uses_upload_remainder(self):
        self.post.side_effect = [chat('{"topics":["Trees"]}')]
        self.assertEqual(extract.syllabus(IMAGE, self.deadline), ['Trees'])
        self.assert_timeouts_within(2)

    def test_paper_gemini_retries_stop_at_upload_deadline_and_preserve_text(self):
        os.environ['OPENROUTER_API_KEY'] = ''

        def slow_failure(*args, **kwargs):
            self.clock.return_value += 1
            raise requests.Timeout()

        self.post.side_effect = slow_failure
        text = extract.Document('exam.txt', 'text/plain', text=QUESTION.text)
        accepted, failures = extract.papers([IMAGE, text], TOPICS, self.deadline)
        self.assert_timeouts_within(2, 1)
        self.assertEqual(accepted, {1: [QUESTION]})
        self.assertEqual([f['index'] for f in failures], [0])

    def test_reused_worker_does_not_constrain_unrelated_json(self):
        self.post.side_effect = [chat(json.dumps(VALID)), chat('{"summary":"OK"}')]
        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(workers, 'MATCH', pool):
            pyq_match.match([QUESTION], TOPICS, self.deadline)
            self.clock.return_value = self.deadline
            self.assertEqual(pool.submit(ai.generate_json, 'summarize').result(), {'summary': 'OK'})
        self.assertEqual(self.post.call_count, 2)


class Classifications(ProviderCase):
    def test_invalid_classification_tries_next_model_before_keywords(self):
        for invalid in ({'topic_name': 'Invented'}, {'confidence': '0.9'}, {'confidence': True},
                        {'confidence': 1.1}, {'out_of_syllabus': 'false'}):
            with self.subTest(invalid=invalid):
                self.post.reset_mock()
                self.post.side_effect = [chat(json.dumps({**VALID, **invalid})), chat(json.dumps(VALID))]
                result = pyq_match.match([QUESTION], TOPICS, monotonic() + workers.UPLOAD_SECONDS)
                self.assertEqual(result, [extract.Question(QUESTION.text, topic='Trees', confidence=0.91)])
                self.assertEqual(self.post.call_count, 2)

    def test_invalid_openrouter_answers_can_recover_with_gemini(self):
        invalid = chat(json.dumps({**VALID, 'topic_name': 'Unknown'}))
        outside = {'topic_name': 'General', 'confidence': 0.8, 'out_of_syllabus': True}
        self.post.side_effect = [invalid, invalid, google(json.dumps(outside))]
        result = pyq_match.match([QUESTION], TOPICS, monotonic() + workers.UPLOAD_SECONDS)
        self.assertEqual(result, [extract.Question(QUESTION.text, confidence=0.8, outside=True)])
        self.assertEqual(self.post.call_count, 3)

    def test_exhausted_chain_still_uses_keywords(self):
        invalid = chat(json.dumps({**VALID, 'confidence': None}))
        self.post.side_effect = [invalid, invalid, response({}, 403)]
        result = pyq_match.match([QUESTION], TOPICS, monotonic() + workers.UPLOAD_SECONDS)
        self.assertEqual(result, [extract.Question(QUESTION.text, topic='Graphs', confidence=0.5)])
        self.assertEqual(self.post.call_count, 3)
