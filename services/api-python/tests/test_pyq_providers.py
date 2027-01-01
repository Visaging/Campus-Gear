"""Exercise provider selection across caller deadlines and PYQ response shapes."""

import base64
import json
from threading import Event, current_thread
from time import monotonic
from unittest.mock import patch

from fastapi import HTTPException

from app import ai, pyq, pyq_extract, pyq_workers
from tests.test_ai_providers import ProviderCase, chat, google, response


class ProviderLimits(ProviderCase):
    def test_stalled_http_holds_capacity_after_caller_timeouts(self):
        for name, image in [('PYQ_VISION_CONCURRENCY', (b'image', 'image/png')),
                            ('PYQ_MATCH_CONCURRENCY', None)]:
            with self.subTest(name=name):
                limit = pyq_workers.concurrency(name)
                release = Event()
                started = []

                def stall(*args, **kwargs):
                    started.append(current_thread())
                    release.wait(5)
                    return response({}, 503)

                self.post.reset_mock()
                self.post.side_effect = stall
                try:
                    for _ in range(limit + 1):
                        token = ai.generation_deadline.set(monotonic() + 0.12)
                        try:
                            self.assertIsNone(ai.generate_validated('test', str, image=image))
                        finally:
                            ai.generation_deadline.reset(token)
                    self.assertEqual(len(started), limit)
                finally:
                    release.set()
                    for thread in started:
                        thread.join(1)
                self.assertEqual(self.post.call_count, limit)
                self.post.side_effect = [chat('ready')]
                self.assertEqual(ai.generate_validated('test', str, image=image), 'ready')


class StudyProviders(ProviderCase):
    def test_invalid_summaries_fall_through_to_gemini(self):
        self.post.side_effect = [chat('{"summary":"  "}'), chat('{"text":"wrong field"}'),
                                 google('{"summary":"  Recovered  "}')]
        result = pyq.topic_summary(pyq.Summary(topic_name='OS', context='Threads'))
        self.assertEqual(result, {'summary': 'Recovered'})
        self.assertEqual(self.post.call_count, 3)

    def test_invalid_mock_paper_retries_within_provider_chain(self):
        req = pyq.MockPaper(course_name='OS', syllabus_topics='Threads', count=1)
        row = {'question_text': 'Explain threads.', 'topic_name': 'Threads', 'marks': 5, 'difficulty': 'easy'}
        for invalid in ([], [row, row], [None], [{**row, 'marks': 21}], [{**row, 'topic_name': 'Unknown'}]):
            with self.subTest(invalid=invalid):
                self.post.reset_mock()
                self.post.side_effect = [chat(json.dumps({'questions': invalid})), chat(json.dumps({'questions': [row]}))]
                result = pyq.mock_paper(req)
                self.assertEqual(result['questions'][0].model_dump(), row)
                self.assertEqual(self.post.call_count, 2)

    def test_bad_responses_exhaust_chain_without_leaking_provider_data(self):
        self.post.side_effect = [chat('{"other":"private"}'), chat('{"summary":5}'), response({}, 403)]
        with self.assertRaises(HTTPException) as error:
            pyq.topic_summary(pyq.Summary(topic_name='OS', context='Threads'))
        self.assertEqual(error.exception.status_code, 503)
        self.assertEqual(error.exception.detail, pyq_extract.BUSY)
        self.assertEqual(self.post.call_count, 3)

    def test_scanned_pdf_uses_free_parser_then_gemini_not_paid_ocr(self):
        raw = b'%PDF-1.5 scan'
        encoded = base64.b64encode(raw).decode()
        with patch('pypdf.PdfReader') as reader:
            reader.return_value.is_encrypted = False
            reader.return_value.pages = [reader.return_value]
            reader.return_value.extract_text.return_value = '   '
            doc = pyq_extract.decode('exam.pdf', 'application/pdf', encoded)
        self.post.side_effect = [chat('{"questions":[]}'), response({}, 400), google('{"questions":["Explain paging."]}'),
                                 chat('{"topics":["Paging"]}')]
        papers, failures = pyq_extract.papers([doc], [], monotonic() + 5)
        self.assertFalse(failures)
        self.assertEqual(papers[0][0].text, 'Explain paging.')
        for call in self.post.call_args_list[:2]:
            body = call.kwargs['json']
            self.assertEqual(body['plugins'], [{'id': 'file-parser', 'pdf': {'engine': 'cloudflare-ai'}}])
            part = body['messages'][0]['content'][1]
            self.assertEqual(part['type'], 'file')
            self.assertEqual(part['file']['file_data'], 'data:application/pdf;base64,' + encoded)
        parts = self.post.call_args.kwargs['json']['contents'][0]['parts']
        self.assertEqual(parts[1]['inline_data'], {'mime_type': 'application/pdf', 'data': encoded})
        self.assertEqual(pyq_extract.syllabus(doc, monotonic() + 5), ['Paging'])
