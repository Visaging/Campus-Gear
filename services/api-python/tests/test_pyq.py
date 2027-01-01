"""Offline client contracts for PYQ courses, coverage and uploads."""

import base64
from datetime import datetime, timezone
from unittest.mock import patch

from app import ai, db, vision
from tests.support import ApiCase


PNG = b'\x89PNG\r\n\x1a\n'


def upload(name, raw, **fields):
    return {'file_name': name, 'data_base64': base64.b64encode(raw).decode(), **fields}


def batch(*papers, syllabus=b'Graphs, Trees; graphs'):
    return {'course_name': 'Algorithms', 'course_code': 'CS1', 'year': 2024, 'exam_type': 'midterm',
            'papers': list(papers), 'syllabus_file_name': 'topics.txt',
            'syllabus_data_base64': base64.b64encode(syllabus).decode()}


class PyqCase(ApiCase):
    def setUp(self):
        super().setUp()
        self.available = self.enterContext(patch.object(ai, 'is_available', return_value=False))
        self.generate = self.enterContext(patch.object(ai, 'generate_json', return_value=None))
        self.questions = self.enterContext(patch.object(vision, 'extract_questions_from_image', return_value=[]))
        self.topics = self.enterContext(patch.object(vision, 'extract_topics_from_image', return_value=[]))

    def post(self, route, body, status=200):
        response = self.client.post('/pyq/' + route, json=body, headers=self.headers)
        self.assertEqual(response.status_code, status, response.text[:500])
        return response.json()

    def get(self, path=''):
        response = self.client.get('/pyq' + path, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text[:500])
        return response.json()

    def assert_empty(self):
        for table in ('courses', 'syllabi', 'topics', 'pyq_papers', 'questions', 'streaks'):
            self.assertFalse(db.query(f'SELECT 1 FROM {table} LIMIT 1'), table)


class Courses(PyqCase):
    def test_ownership_reuse_counts_and_syllabus_xp(self):
        self.assertEqual(self.client.get('/pyq').status_code, 401)
        db.execute("INSERT INTO courses(id, user_id, name) VALUES('portal-sync-test', ?, 'Algorithms')", [self.uid])
        body = {'course_name': ' Algorithms ', 'course_code': ' CS1 ',
                'topics': [{'name': 'Graphs'}, {'name': ' graphs '}, {'name': 'Trees', 'unit_order': 2}]}
        first = self.post('syllabus', body)
        self.assertEqual(first['topics_created'], 2)
        self.assertEqual(self.post('syllabus', body), {**first, 'topics_created': 0})
        self.assertEqual(db.fetch_one('SELECT xp FROM streaks WHERE user_id=?', [self.uid])['xp'], 25)
        other = self.auth('student-2')
        second = self.client.post('/pyq/syllabus', json=body, headers=other).json()
        cid = first['course_id']
        self.assertNotEqual(cid, second['course_id'])
        for path in ('/pyq/', '/pyq/topics/'):
            self.assertEqual(self.client.get(path + cid, headers=other).status_code, 404)
        result = self.post('upload', {'course_name': 'ALGORITHMS', 'year': 2024, 'questions': [
            {'question_text': 'Define paths.', 'topic_name': 'GRAPHS'},
            {'question_text': 'Define a list.', 'topic_name': 'Lists'},
            {'question_text': 'List operations?', 'topic_name': ' lists '},
        ]})
        self.assertEqual((result['course_id'], result['topics_created'], result['questions_added']), (cid, 1, 3))
        self.assertEqual(self.get()['courses'], [{'id': cid, 'name': 'Algorithms', 'code': 'CS1',
                                                'papers': 1, 'questions': 3}])
        self.assertEqual(db.fetch_one("SELECT pyq_count FROM topics WHERE name='Lists'")['pyq_count'], 2)

    def test_real_ids_clusters_year_weights_and_zero_question_coverage(self):
        year = datetime.now(timezone.utc).year
        cid = self.post('syllabus', {'course_name': 'OS', 'topics': [{'name': 'Paging'}, {'name': 'Files'}]})['course_id']
        question = {'question_text': 'Explain paging.', 'topic_name': 'paging', 'marks': 4}
        self.post('upload', {'course_name': 'OS', 'year': year - 3, 'questions': [question, question]})
        saved = self.post('upload', {'course_name': 'OS', 'year': year, 'questions': [
            question, {'question_text': 'Unassigned?', 'marks': 2}]})
        detail = self.get('/' + cid)
        self.assertEqual(detail['course'], {'id': cid, 'name': 'OS', 'code': ''})
        paper = detail['papers'][0]
        self.assertEqual((paper['id'], paper['title'], paper['total_marks'], paper['question_count']),
                         (saved['paper_id'], f'OS {year}', 6, 2))
        self.assertEqual(len(detail['questions']), 4)
        page, unknown, empty = detail['topics']
        tid = db.fetch_one("SELECT id FROM topics WHERE name='Paging'")['id']
        self.assertEqual((page['topic_id'], page['question_count'], page['total_marks']), (tid, 3, 12))
        self.assertEqual(page['year_weights'], [[year - 3, 2], [year, 1]])
        self.assertAlmostEqual(page['likelihood'], (3 * 60 / 50 + 1 + 2 / 4) / 100)
        self.assertTrue(page['syllabus_covered'])
        self.assertEqual((unknown['topic_id'], unknown['topic_name'], unknown['syllabus_covered']),
                         (None, 'Uncategorized', False))
        self.assertEqual((empty['topic_name'], empty['question_count'], empty['year_weights'],
                          empty['syllabus_covered'], empty['likelihood']), ('Files', 0, [], True, 0.1))
        mobile = self.get('/topics/' + cid)
        self.assertEqual((mobile['course_id'], mobile['course_name'], mobile['current_year']), (cid, 'OS', year))
        files, paging = mobile['topics']
        self.assertEqual((files['pyq_count'], files['likelihood']), (0, 0.1))
        self.assertEqual(paging, {'topic_id': tid, 'topic_name': 'Paging', 'syllabus_covered': True,
                                  'year_weights': [[year, 1], [year - 3, 2]], 'pyq_count': 3, 'likelihood': 0.75})

    def test_old_outside_links_do_not_inflate_syllabus_coverage(self):
        body = {'course_name': 'OS', 'year': 2024,
                'questions': [{'question_text': 'Define a graph.', 'topic_name': 'Paging'}]}
        saved = self.post('upload', body)
        # Older Rust uploads resolved a topic ID even for outside questions.
        db.execute('UPDATE questions SET out_of_syllabus=1 WHERE pyq_paper_id=?', [saved['paper_id']])
        self.post('upload', {**body, 'questions': [{'question_text': 'What is paging?', 'topic_name': 'Paging'}]})
        cid = saved['course_id']
        detail = self.get('/' + cid)
        counts = {t['topic_name']: t['question_count'] for t in detail['topics']}
        self.assertEqual(counts, {'Uncategorized': 1, 'Paging': 1})
        topic = self.get('/topics/' + cid)['topics'][0]
        self.assertEqual((topic['pyq_count'], topic['year_weights']), (1, [[2024, 1]]))
        self.assertEqual(db.fetch_one('SELECT pyq_count FROM topics WHERE id=?', [topic['topic_id']])['pyq_count'], 1)

    def test_bad_requests_are_not_extraction_failures(self):
        good = upload('one.png', PNG + b'1')
        for path, fields in [
            ('upload', {'questions': []}), ('upload', {'questions': [{'question_text': '  '}]}),
            ('upload', {'questions': [{'question_text': 'Explain.', 'marks': -1}]}),
            ('syllabus', {'topics': [{'name': ' '}]}), ('syllabus', {'topics': []}),
            ('upload-files', {'files': []}), ('upload-files', {'files': [good] * 11}),
            ('upload-file', {**good, 'year': 1949}), ('upload-file', {**good, 'course_name': ' '}),
            ('syllabus-file', {**good, 'file_name': ' '}), ('upload-file', upload('x.txt', b'\xff')),
            ('upload-file', upload('paper.pdf', b'\x00invalid', content_type='application/pdf')),
            ('batch-upload', batch()), ('batch-upload', batch(good, {**good, 'year': 2101})),
            ('batch-upload', batch(good, {**good, 'data_base64': 'not-base64'})),
            ('batch-upload', {**batch(good), 'syllabus_data_base64': ''}),
        ]:
            with self.subTest(path=path, fields=list(fields)):
                self.post(path, {'course_name': 'OS', **fields}, 400)
        self.questions.assert_not_called()
        self.topics.assert_not_called()
        self.assert_empty()


class Files(PyqCase):
    def test_syllabus_image_then_text_with_data_uri_and_keyword_mapping(self):
        self.topics.return_value = [{'name': 'Memory Management'}, {'name': 'Deadlocks'}]
        saved = self.post('syllabus-file', {'course_name': 'OS', **upload('unit.jpg', PNG + b'syllabus')})
        self.topics.assert_called_once_with(PNG + b'syllabus', 'image/png')
        paper = upload('test.md', b'Final exam\nQ.1) Explain paging\nin detail. (10 marks)\n2. Define deadlock. [8]')
        paper['data_base64'] = 'data:text/plain;base64,' + paper['data_base64']
        result = self.post('upload-file', {'course_name': 'OS', **paper})
        self.assertEqual((result['course_id'], result['topics_created']), (saved['course_id'], 0))
        detail = self.get('/' + result['course_id'])
        self.assertEqual(detail['papers'][0]['total_marks'], 18)
        self.assertEqual(detail['papers'][0]['exam_type'], 'final')
        self.assertEqual([(q['question_text'], q['topic_name']) for q in detail['questions']], [
            ('Explain paging in detail.', 'Memory Management'), ('Define deadlock.', 'Deadlocks')])
        self.generate.assert_not_called()

    def test_image_hint_without_syllabus_does_not_create_coverage(self):
        self.available.return_value = True
        self.questions.return_value = [{'question_text': 'What is paging?', 'topic_name': 'Memory Management'}]
        result = self.post('upload-file', {'course_name': 'OS', **upload('page.png', PNG)})
        self.assertEqual(result['topics_created'], 0)
        detail = self.get('/' + result['course_id'])
        self.assertFalse(detail['topics'][0]['syllabus_covered'])
        self.assertIsNone(detail['topics'][0]['topic_id'])
        self.assertIs(detail['questions'][0]['out_of_syllabus'], False)
        self.generate.assert_not_called()

    def test_embedded_pdf_and_empty_or_scanned_inputs(self):
        pdf = {'course_name': 'OS', **upload('file.pdf', b'%PDF-1.5')}
        with patch('pypdf.PdfReader') as reader:
            reader.return_value.pages = []
            self.post('upload-file', pdf, 422)
            self.post('syllabus-file', pdf, 422)
            self.post('upload-file', {'course_name': 'OS', **upload('p.txt', b'Answer all questions.')}, 422)
            self.assert_empty()
            reader.return_value.pages = [reader.return_value]
            reader.return_value.extract_text.return_value = 'What are page tables?'
            result = self.post('upload-file', pdf)
        self.assertEqual(result['questions_added'], 1)
        self.questions.assert_not_called()

    def test_multi_page_paper_deduplicates_and_accounts_for_missing_pages(self):
        self.questions.side_effect = vision.VisionUnavailable('internal provider detail')
        result = self.post('upload-files', {'course_name': 'OS', 'files': [
            upload('a.txt', b'Q1. What is paging?'), upload('b.png', PNG + b'2'),
            upload('c.txt', b'Q1. WHAT  IS PAGING?\nQ2. What is a thread?'), upload('d.txt', b'  '),
        ]})
        self.assertEqual(result['questions_added'], 2)
        self.assertEqual(result['failures'], [
            {'index': 1, 'file_name': 'b.png', 'reason': 'provider_unavailable'},
            {'index': 3, 'file_name': 'd.txt', 'reason': 'no_content'}])
        detail = self.get('/' + result['course_id'])
        self.assertEqual([p['title'] for p in detail['papers']], ['pages'])
        self.assertEqual([q['question_text'] for q in detail['questions']], ['What is paging?', 'What is a thread?'])

    def test_empty_vs_outage_and_required_syllabus(self):
        image = upload('exam.png', PNG + b'1')
        body = {'course_name': 'OS', **image}
        self.post('upload-file', body, 422)
        self.post('batch-upload', batch(image), 422)
        self.post('batch-upload', batch(image, syllabus=b'   '), 422)
        self.questions.side_effect = vision.VisionUnavailable('untrusted detail')
        self.topics.side_effect = RuntimeError('untrusted detail')
        for path, request in [('upload-file', body), ('syllabus-file', body),
                              ('upload-files', {'course_name': 'OS', 'files': [image]}),
                              ('batch-upload', batch(image, image)), ('batch-upload', batch(image, syllabus=PNG))]:
            with self.subTest(path=path):
                error = str(self.post(path, request, 503))
                self.assertIn('try again', error.lower())
                self.assertNotIn('untrusted detail', error)
        self.assert_empty()


class StudyTools(PyqCase):
    def test_summary_and_mock_paper_require_real_json(self):
        summary = {'topic_name': 'Trees', 'context': 'Binary search'}
        paper = {'course_name': 'Algorithms', 'syllabus_topics': 'Trees, Graphs', 'count': 1}
        self.post('ai-topic-summary', {**summary, 'context': ' '}, 400)
        self.post('ai-mock-paper', {**paper, 'count': 11}, 400)
        self.post('ai-topic-summary', summary, 503)
        self.generate.assert_not_called()
        self.available.return_value = True
        self.generate.return_value = {'summary': 'A BST orders keys by subtree.'}
        self.assertEqual(self.post('ai-topic-summary', summary), self.generate.return_value)
        question = {'question_text': 'Describe a BST.', 'topic_name': 'Trees', 'marks': 5, 'difficulty': 'easy'}
        self.generate.return_value = {'questions': [question]}
        self.assertEqual(self.post('ai-mock-paper', paper), {'questions': [question]})
        for invalid in (None, {}, {'questions': [{**question, 'marks': -1}]},
                        {'questions': [{**question, 'topic_name': 'Unrelated'}]}):
            self.generate.return_value = invalid
            self.post('ai-mock-paper', paper, 503)
        self.generate.side_effect = RuntimeError('internal failure')
        self.assertNotIn('internal failure', str(self.post('ai-topic-summary', summary, 503)))
