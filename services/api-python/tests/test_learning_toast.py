from app.db import execute
from tests.support import ApiCase


class ToastTests(ApiCase):
    def record(self, transcript, seconds, title=None):
        return self.client.post('/toast/record', headers=self.headers,
                                json={'duration_seconds': seconds, 'transcript': transcript, 'title': title})

    def metrics(self, headers=None):
        return self.client.get('/toast/metrics', headers=headers or self.headers).json()

    def test_invalid_speeches_are_not_saved(self):
        for text, seconds, title in [('!!!', 10, ''), ('', 10, ''), ('word', 0, ''),
                                     ('word', 86401, ''), ('word', 10, 'a' * 201)]:
            with self.subTest(seconds=seconds, title=title):
                result = self.record(text, seconds, title)
                self.assertEqual(result.status_code, 400)
                self.assertIn('error', result.json())
        self.assertEqual(self.metrics(), {'sessions_count': 0, 'avg_wpm': 0, 'avg_filler_rate_pct': 0,
                                          'best_toast_score': 0, 'total_speaking_seconds': 0, 'sessions': []})

    def test_filler_phrases_pace_coaching_and_history(self):
        slow = self.record('UM! You_know, um; kind of café matlab', 20, '  ').json()
        self.assertEqual(slow['title'], 'Untitled speech')
        self.assertEqual(slow['word_count'], 8)
        self.assertEqual(slow['filler_breakdown'], {'um': 2, 'matlab': 1, 'you know': 1, 'kind of': 1})
        self.assertEqual(slow['filler_word_count'], 5)
        self.assertEqual((slow['wpm'], slow['toast_score'], slow['pause_estimate_sec']), (24, 10, 17.1))
        self.assertIn('17.1s', slow['tips'][1])
        self.assertIn("'um'", slow['tips'][2])
        clean = self.record('one two three four', 2, '  Talk ').json()
        self.assertEqual((clean['title'], clean['toast_score']), ('Talk', 100))
        self.assertIn('No filler', clean['tips'][-1])
        metrics = self.metrics()
        self.assertEqual(metrics['sessions_count'], 2)
        self.assertEqual(metrics['avg_wpm'], 72)
        self.assertEqual(metrics['avg_filler_rate_pct'], 31.3)
        self.assertEqual(metrics['best_toast_score'], 100)
        self.assertEqual(metrics['total_speaking_seconds'], 22)
        self.assertEqual(metrics['sessions'][0]['id'], clean['session_id'])
        self.assertEqual(metrics['sessions'][1]['filler_breakdown'], slow['filler_breakdown'])
        self.assertFalse(self.metrics(self.auth('student-2'))['sessions'])
        execute("UPDATE toast_metrics SET filler_breakdown='invalid'")
        self.assertEqual(self.metrics()['sessions'][1]['filler_breakdown'], {})

    def test_recent_limit_and_rushed_score(self):
        for i in range(51):
            response = self.record('one two three four', 1, str(i)).json()
        self.assertEqual(response['toast_score'], 83.3)
        self.assertIn('rushed', response['tips'][0])
        metrics = self.metrics()
        self.assertEqual(metrics['sessions_count'], 50)
        self.assertEqual(metrics['sessions'][-1]['title'], '1')
        self.assertEqual(metrics['total_speaking_seconds'], 50)
