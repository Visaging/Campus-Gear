"""Exercise the real provider chain with only the outbound HTTP boundary mocked."""

import os
import unittest
from unittest.mock import Mock, patch

import requests

from app import config, gemini, llm, vision

PRIMARY = 'particle-ai/particle-1:free'


def response(payload, status=200):
    result = Mock(status_code=status, text=str(payload))
    result.json.return_value = payload
    if status >= 400:
        result.raise_for_status.side_effect = requests.HTTPError(str(status))
    return result


def chat(text):
    return response({'choices': [{'message': {'content': text}}]})


def google(text):
    parts = [{'thought': True, 'text': 'ignore'}, {'text': text}]
    return response({'candidates': [{'content': {'parts': parts}}]})


class ProviderCase(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            'OPENROUTER_API_KEY': ' test-router ', 'GEMINI_API_KEY': ' test-google ',
            'OPENROUTER_MODEL': '', 'OPENROUTER_FALLBACK_MODEL': '', 'GEMINI_MODEL': '',
        }))
        self.post = self.enterContext(patch('requests.post', autospec=True))
        self.post.side_effect = AssertionError('unexpected HTTP request')

    def models(self):
        return [call.kwargs['json'].get('model') or call.args[0].split('/')[-1].split(':')[0]
                for call in self.post.call_args_list]


class JsonProviders(ProviderCase):
    def setUp(self):
        super().setUp()
        from app import ai
        self.ai = ai

    def test_availability_is_local_and_blank_keys_disable_requests(self):
        os.environ.update(OPENROUTER_API_KEY='  ', GEMINI_API_KEY='\t')
        self.assertFalse(self.ai.is_available())
        self.assertIsNone(self.ai.generate_json('plan'))
        os.environ['GEMINI_API_KEY'] = 'configured'
        self.assertTrue(self.ai.is_available())
        os.environ.update(OPENROUTER_API_KEY='configured', GEMINI_API_KEY='')
        self.assertTrue(self.ai.is_available())
        self.post.assert_not_called()

    def test_fenced_primary_object_stops_chain(self):
        self.post.side_effect = [chat('```json\n{"correct": false}\n```')]
        self.assertEqual(self.ai.generate_json('grade'), {'correct': False})
        self.assertEqual(self.models(), [PRIMARY])
        request = self.post.call_args.kwargs
        self.assertEqual(request['headers']['Authorization'], 'Bearer test-router')
        self.assertEqual(request['json']['messages'], [{'role': 'user', 'content': 'grade'}])
        self.assertEqual(request['json']['response_format'], {'type': 'json_object'})

    def test_overrides_timeout_invalid_answer_busy_then_success(self):
        os.environ.update(OPENROUTER_MODEL=' primary ', OPENROUTER_FALLBACK_MODEL='secondary',
                          GEMINI_MODEL='preview')
        self.post.side_effect = [requests.Timeout(), chat('not json'), response({}, 429),
                                 google('{"summary":"Recovered"}')]
        self.assertEqual(self.ai.generate_json('summary'), {'summary': 'Recovered'})
        self.assertEqual(self.models(), ['primary', 'secondary', 'preview', config.GEMINI_MODEL_CHAIN[0]])
        for call in self.post.call_args_list:
            self.assertFalse(call.kwargs['allow_redirects'])
            self.assertTrue(0 < call.kwargs['timeout'] <= 10)
        google_request = self.post.call_args.kwargs
        self.assertEqual(google_request['headers']['x-goog-api-key'], 'test-google')
        self.assertEqual(google_request['json']['contents'][0]['parts'], [{'text': 'summary'}])
        self.assertEqual(google_request['json']['generationConfig']['responseMimeType'], 'application/json')

    def test_invalid_structured_answers_retry_before_routers_use_get(self):
        for invalid in ('[]', '[{"correct":true}]', 'true', 'null', '"busy"', '{}',
                        '{"error":"overloaded"}', '{"x":NaN}', '{"x":1e999}', '{"a":{"b":1}'):
            with self.subTest(reply=invalid):
                self.post.reset_mock()
                self.post.side_effect = [chat(invalid), chat('{"plan":"Read"}')]
                self.assertEqual(self.ai.generate_json('plan'), {'plan': 'Read'})
                self.assertEqual(self.models(), [PRIMARY, 'openrouter/free'])

    def test_malformed_envelopes_and_invalid_gemini_json_keep_walking(self):
        self.post.side_effect = [response({'choices': []}), response({'error': {'code': 503}}),
                                 response({'candidates': [None]}), google('no answer'),
                                 google('{"plan":"Practice"}')]
        self.assertEqual(self.ai.generate_json('plan'), {'plan': 'Practice'})
        self.assertEqual(self.models(), [PRIMARY, 'openrouter/free', *config.GEMINI_MODEL_CHAIN[:3]])

    def test_deduplicates_models_and_stops_on_bad_gemini_key(self):
        os.environ.update(OPENROUTER_MODEL='same', OPENROUTER_FALLBACK_MODEL='same',
                          GEMINI_MODEL=config.GEMINI_MODEL_CHAIN[0])
        self.post.side_effect = [response({}, 503), response({}, 403)]
        self.assertIsNone(self.ai.generate_json('summary'))
        self.assertEqual(self.models(), ['same', config.GEMINI_MODEL_CHAIN[0]])

    def test_one_budget_even_when_multiple_models_time_out(self):
        clock = Mock(return_value=0.0)

        def timeout(*args, timeout, **kwargs):
            clock.return_value += timeout
            raise requests.Timeout()

        self.post.side_effect = timeout
        with patch.object(self.ai, 'monotonic', clock):
            self.assertIsNone(self.ai.generate_json('plan'))
        self.assertLessEqual(clock.return_value, 20)
        self.assertGreaterEqual(self.post.call_count, 3)


class ImageProviders(ProviderCase):
    def test_blank_credentials_are_unavailable_not_empty(self):
        os.environ.update(OPENROUTER_API_KEY=' ', GEMINI_API_KEY='')
        with self.assertRaises(vision.VisionUnavailable):
            vision.extract_questions_from_image(b'photo', 'image/jpeg')
        self.post.assert_not_called()

    def test_bad_question_rows_retry_and_snap_known_topic(self):
        self.post.side_effect = [chat('{"questions":[null,{}, {"question_text":[1]}]}'),
                                 chat('{"questions":[{"text":" Explain SQL. ", "marks":"[5]", '
                                      '"topic":"databases"}, "", null]}')]
        result = vision.extract_questions_from_image(b'abc', 'image/jpg', ['Databases'])
        self.assertEqual(result, [{'question_text': 'Explain SQL.', 'marks': 5, 'topic_name': 'Databases'}])
        self.assertEqual(self.models(), [PRIMARY, 'openrouter/free'])
        content = self.post.call_args.kwargs['json']['messages'][0]['content']
        self.assertIn('Databases', content[0]['text'])
        self.assertEqual(content[1]['image_url']['url'], 'data:image/jpeg;base64,YWJj')

    def test_topics_fall_through_invalid_gemini_then_deduplicate(self):
        os.environ['GEMINI_MODEL'] = 'preview'
        self.post.side_effect = [response({}, 429), chat('{"topics":[44,{},true]}'),
                                 google('{"questions":[]}'), google('{"topics":["- SQL", "sql", {"title":"Keys"}]}')]
        self.assertEqual(vision.extract_topics_from_image(b'abc', 'image/png'),
                         [{'name': 'SQL', 'unit_order': 0}, {'name': 'Keys', 'unit_order': 0}])
        self.assertEqual(self.models(), [PRIMARY, 'openrouter/free', 'preview', config.GEMINI_MODEL_CHAIN[0]])
        parts = self.post.call_args.kwargs['json']['contents'][0]['parts']
        self.assertEqual(parts[1]['inline_data'], {'mime_type': 'image/png', 'data': 'YWJj'})

    def test_intentionally_empty_is_not_an_outage(self):
        self.post.side_effect = [chat('{"questions":[]}'), chat('{"topics":[]}')]
        self.assertEqual(vision.extract_questions_from_image(b'abc', ''), [])
        self.assertEqual(vision.extract_topics_from_image(b'abc', ''), [])
        self.assertEqual(self.post.call_count, 2)

    def test_busy_exhaustion_does_not_expose_errors_and_next_upload_can_recover(self):
        self.post.side_effect = [requests.Timeout('test-router'), response({'error': 'private-output'}),
                                 response({'error': 'test-google'}, 401), chat('{"topics":["SQL"]}')]
        with patch('logging.Logger._log') as log, self.assertRaises(vision.VisionUnavailable) as error:
            vision.extract_topics_from_image(b'abc', 'image/png')
        for secret in ('test-router', 'test-google', 'private-output'):
            self.assertNotIn(secret, str(error.exception))
            self.assertNotIn(secret, str(log.call_args_list))
        self.assertEqual(vision.extract_topics_from_image(b'abc', 'image/png'), [{'name': 'SQL', 'unit_order': 0}])
        self.assertEqual(self.post.call_count, 4)

    def test_timeouts_do_not_stack_per_gemini_candidate(self):
        from app import ai
        clock = Mock(return_value=0.0)

        def timeout(*args, timeout, **kwargs):
            clock.return_value += timeout
            raise requests.Timeout()

        self.post.side_effect = timeout
        with patch.object(ai, 'monotonic', clock), self.assertRaises(vision.VisionUnavailable):
            vision.extract_topics_from_image(b'abc', 'image/png')
        self.assertLessEqual(clock.return_value, 25)
        self.assertEqual(self.models()[:3], [PRIMARY, 'openrouter/free', config.GEMINI_MODEL_CHAIN[0]])


class LegacyProviders(ProviderCase):
    def test_gemini_auth_error_is_sanitized(self):
        self.post.side_effect = [response({'error': 'private-output'}, 403)]
        with patch('logging.Logger._log') as log, self.assertRaises(gemini.GeminiError) as error:
            gemini.generate_text('summary', 'test-google')
        self.assertNotIn('private-output', str(error.exception))
        self.assertNotIn('private-output', str(log.call_args_list))
        self.assertEqual(self.post.call_count, 1)

    def test_topic_match_rejects_invented_topics_and_honors_explicit_model(self):
        self.post.side_effect = [chat('invented'), response({}, 503), google('"sql"')]
        self.assertEqual(llm.match_topics('Explain joins.', ['SQL'], 'first', 'second', 'override'), 'SQL')
        self.assertEqual(self.models(), [PRIMARY, 'openrouter/free', 'override'])

    def test_topic_match_preserves_keyword_fallback(self):
        self.post.side_effect = [chat('invented'), chat('also invented'), response({}, 403)]
        self.assertEqual(llm.match_topics('Explain SQL.', ['SQL', 'Trees'], 'first', 'second'), 'SQL')
        self.assertEqual(llm.match_topics('anything', []), '')
