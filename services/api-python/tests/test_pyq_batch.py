"""Flat web upload contract, provider concurrency and transaction regressions."""

import os
from threading import Barrier, Event, Lock
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import db, vision
from tests.test_pyq import PNG, PyqCase, batch, upload


class Overlap:
    """Force the first two calls to overlap and the second to finish first."""

    def __init__(self):
        self.lock = Lock()
        self.barrier = Barrier(2, timeout=3)
        self.release = Event()
        self.active = self.peak = self.started = 0

    def visit(self, first):
        with self.lock:
            self.active += 1
            self.started += 1
            call = self.started
            self.peak = max(self.active, self.peak)
        try:
            if call <= 2:
                self.barrier.wait()
                if first:
                    if not self.release.wait(3):
                        raise TimeoutError
                else:
                    self.release.set()
        finally:
            with self.lock:
                self.active -= 1


class Batch(PyqCase):
    def test_parallel_vision_and_matching_ordered_atomic_writes(self):
        scans, matches = Overlap(), Overlap()
        self.topics.return_value = [{'name': 'Trees'}, {'name': 'Graphs'}, {'name': 'trees'}]
        self.available.return_value = True

        def extract(raw, mime, known_topics):
            scans.visit(raw.endswith(b'0'))
            return [{'question_text': f'Explain algorithm {raw[-1:].decode()}.', 'marks': 7,
                     'topic_name': 'Not a real topic'}]

        def match(prompt):
            matches.visit('algorithm 0.' in prompt)
            if 'algorithm 1.' in prompt:
                return {'topic_name': 'General', 'confidence': 0.81, 'out_of_syllabus': True}
            return {'topic_name': 'gRaphS', 'confidence': 0.94, 'out_of_syllabus': False}

        self.questions.side_effect = extract
        self.generate.side_effect = match
        papers = [upload(f'{i}.png', PNG + str(i).encode()) for i in range(4)]
        papers[1].update(title=' Second ', year=2023, exam_type='final')
        body = {**batch(*papers, syllabus=b'\xff\xd8\xffsyllabus'), 'syllabus_file_name': 'course.jpg',
                'syllabus_content_type': 'image/jpg'}
        with patch.dict(os.environ, PYQ_VISION_CONCURRENCY='2', PYQ_MATCH_CONCURRENCY='2'), \
                patch.object(db, 'batch', wraps=db.batch) as write:
            result = self.post('batch-upload', body)
        self.topics.assert_called_once_with(b'\xff\xd8\xffsyllabus', 'image/jpeg')
        self.assertEqual((scans.peak, matches.peak), (2, 2))
        self.assertEqual((scans.started, matches.started), (4, 4))
        self.assertTrue(all(call.args[1:] == ('image/png', ['Trees', 'Graphs'])
                            for call in self.questions.call_args_list))
        write.assert_called_once()
        self.assertEqual((result['papers_created'], result['questions_added'], result['topics_created']), (4, 4, 2))
        self.assertEqual(db.fetch_one('SELECT xp FROM streaks WHERE user_id=?', [self.uid])['xp'], 25)
        rows = db.records('SELECT * FROM pyq_papers ORDER BY rowid')
        self.assertEqual([r['file_name'] for r in rows], [p['file_name'] for p in papers])
        self.assertEqual([(r['title'], r['year'], r['exam_type'], r['total_marks'], r['file_type'])
                          for r in rows[:2]], [('0.png', 2024, 'midterm', 7, 'image/png'),
                                               ('Second', 2023, 'final', 7, 'image/png')])
        questions = db.records('SELECT * FROM questions ORDER BY rowid')
        tid = db.fetch_one("SELECT id FROM topics WHERE name='Graphs'")['id']
        for i, q in enumerate(questions):
            self.assertEqual(q['pyq_paper_id'], rows[i]['id'])
            self.assertEqual(q['question_text'], f'Explain algorithm {i}.')
            self.assertEqual(q['topic_id'], None if i == 1 else tid)
            self.assertAlmostEqual(q['topic_match_confidence'], 0.81 if i == 1 else 0.94)
            self.assertEqual(q['out_of_syllabus'], int(i == 1))
        detail = self.get('/' + result['course_id'])
        self.assertIs(detail['questions'][-1]['out_of_syllabus'], True)
        self.assertEqual(detail['topics'][0]['topic_id'], tid)
        self.assertEqual(detail['topics'][0]['question_count'], 3)

    def test_partial_batch_duplicates_filenames_and_no_phantom_papers(self):
        self.questions.side_effect = vision.VisionUnavailable('not for the response')
        body = batch(upload('a.png', PNG), upload('a.txt', b'Section A. Answer all questions.'),
                     upload('a.txt', b'Q1: Explain Dijkstra. (8 marks)'))
        result = self.post('batch-upload', body)
        self.assertEqual(result['failures'], [
            {'index': 0, 'file_name': 'a.png', 'reason': 'provider_unavailable'},
            {'index': 1, 'file_name': 'a.txt', 'reason': 'no_content'}])
        self.assertEqual((result['papers_created'], result['questions_added']), (1, 1))
        detail = self.get('/' + result['course_id'])
        self.assertEqual(len(detail['papers']), 1)
        self.assertEqual(detail['questions'][0]['topic_name'], 'Graphs')
        self.assertIs(detail['questions'][0]['out_of_syllabus'], False)
        self.assertEqual(db.fetch_one('SELECT topic_match_confidence FROM questions')['topic_match_confidence'], 0.5)

    @patch('app.pyq_workers.UPLOAD_SECONDS', 0)
    def test_expired_upload_preserves_text_and_never_restarts_matching_budget(self):
        self.available.return_value = True
        image = upload('scan.png', PNG)
        self.post('batch-upload', batch(image), 503)
        self.assert_empty()
        result = self.post('batch-upload', batch(image, upload('p.txt', b'1. Explain Dijkstra.')))
        self.assertEqual(result['failures'], [{'index': 0, 'file_name': 'scan.png', 'reason': 'timeout'}])
        self.assertEqual((result['papers_created'], result['questions_added']), (1, 1))
        detail = self.get('/' + result['course_id'])
        self.assertEqual(detail['questions'][0]['topic_name'], 'Graphs')
        self.questions.assert_not_called()
        self.generate.assert_not_called()

    def test_bad_matches_use_syllabus_only_fallback(self):
        self.available.return_value = True
        bad = {'topic_name': 'Invented', 'confidence': 0.9, 'out_of_syllabus': False}
        self.generate.side_effect = [bad, {**bad, 'topic_name': 'Trees', 'confidence': float('nan')},
                                     {**bad, 'topic_name': 'Trees', 'out_of_syllabus': 'false'}, None,
                                     RuntimeError('provider error')]
        paper = b'\n'.join([f'Q{i}. Explain graphs method {i}.'.encode() for i in range(1, 5)] +
                           [b'Q5. Describe an unrelated experiment.'])
        with patch.dict(os.environ, PYQ_MATCH_CONCURRENCY='1'):
            result = self.post('batch-upload', batch(upload('p.txt', paper)))
        self.assertEqual(result['topics_created'], 2)
        self.assertEqual(self.generate.call_count, 5)
        rows = db.records('''SELECT t.name, q.topic_match_confidence AS score, q.out_of_syllabus AS outside
                             FROM questions q LEFT JOIN topics t ON t.id=q.topic_id ORDER BY q.rowid''')
        self.assertEqual(rows, [{'name': 'Graphs', 'score': 0.6, 'outside': 0}] * 4 +
                         [{'name': None, 'score': 0.3, 'outside': 1}])
        self.assertEqual(len(db.query('SELECT 1 FROM topics')), 2)

    def test_failed_transaction_keeps_the_whole_batch_out(self):
        db.execute("""CREATE TRIGGER fail_question BEFORE INSERT ON questions
                      BEGIN SELECT RAISE(ABORT, 'forced rollback'); END""")
        body = batch(upload('p.txt', b'1. Describe trees.'))
        client = TestClient(self.client.app, raise_server_exceptions=False)
        self.addCleanup(client.close)
        with patch.object(db, 'batch', wraps=db.batch) as write:
            response = client.post('/pyq/batch-upload', json=body, headers=self.headers)
            write.assert_called_once()
        self.assertEqual(response.status_code, 500)
        self.assertNotIn('forced rollback', response.text)
        self.assert_empty()
