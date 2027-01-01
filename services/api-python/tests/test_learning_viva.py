import json
from unittest.mock import patch

from app.db import execute, query
from tests.support import ApiCase


class VivaTests(ApiCase):
    def start(self, **body):
        return self.client.post('/viva/session', headers=self.headers, json=body)

    def grade(self, session, answers, headers=None):
        return self.client.post('/viva/grade', headers=headers or self.headers,
                                json={'session_id': session['session_id'], 'answers': answers})

    def test_template_fallback_clamping_and_validation(self):
        self.assertEqual(self.start(topic_name=' ').status_code, 400)
        self.assertEqual(self.start(topic_name='a' * 201).status_code, 400)
        self.assertEqual(self.start(course_id='unknown').status_code, 404)
        session = self.start(topic_name='  Trees ', mode='other', count=0, difficulty='easy').json()
        self.assertEqual(session['mode'], 'text')
        self.assertEqual(session['generation_mode'], 'template')
        self.assertEqual(session['questions'], [{'question_text': 'What is Trees in simple terms?',
                                                 'source': 'generated', 'marks': 10}])
        harder = self.start(topic_name='Trees', count=9, difficulty='hard').json()
        self.assertEqual(len(harder['questions']), 5)
        self.assertIn('trade-offs', harder['questions'][0]['question_text'])
        self.assertEqual(self.grade(session, []).json()['error'], 'expected 1 answers, got 0')
        self.assertEqual(self.grade(session, [''] * 21).status_code, 400)
        self.assertEqual(self.grade(session, [''], self.auth('student-2')).status_code, 404)
        low = self.grade(session, ['']).json()
        self.assertEqual(low['next_difficulty'], 'easy')
        self.assertEqual(low['overall']['percentage'], 0)
        self.assertEqual(low['answers'][0]['result']['letter_grade'], 'F')
        self.assertIn('trees, simple, terms', low['answers'][0]['follow_up_prompt'])
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 15)

    def test_owned_questions_ai_top_up_and_history(self):
        execute("INSERT INTO courses (id,user_id,name) VALUES ('c',?,'Algorithms')", [self.uid])
        execute("INSERT INTO syllabi (id,course_id) VALUES ('s','c')")
        execute("INSERT INTO topics (id,syllabus_id,name) VALUES ('t','s','Sorting')")
        execute("INSERT INTO pyq_papers (id,course_id) VALUES ('p','c')")
        execute("""INSERT INTO questions (id,pyq_paper_id,topic_id,question_text,marks)
                   VALUES ('q','p','t','Explain sorting.',0)""")
        other = self.auth('student-2')
        self.assertEqual(self.client.post('/viva/session', headers=other, json={'course_id': 'c'}).status_code, 404)
        their = self.client.post('/viva/session', headers=other, json={'topic_name': 'Sort'}).json()
        self.assertEqual(their['generation_mode'], 'template')
        self.assertEqual(self.start(course_id='c').json()['topic_name'], 'Algorithms')
        with patch('app.viva.generate_json', return_value={'questions': [
                {'question': 'How does merge sort work?', 'marks': 30}, {'question': 'short'}]}) as ai:
            session = self.start(course_id=' c ', topic_name='sORT', count=3, mode='voice').json()
            self.assertIn('2 concise', ai.call_args.args[0])
        self.assertEqual(session['generation_mode'], 'pyq+llm')
        self.assertEqual([q['source'] for q in session['questions']], ['pyq', 'llm', 'generated'])
        self.assertEqual([q['marks'] for q in session['questions']], [1, 20, 10])
        self.assertEqual(len(self.client.get('/viva/sessions', headers=self.headers).json()['sessions']), 2)
        with patch('app.viva.generate_json') as ai:
            session = self.start(topic_name='Sorting', mode='voice', count=1).json()
            ai.assert_not_called()
        self.assertEqual(session['generation_mode'], 'pyq+template')
        answer = '  Sort ' + ' '.join(f'term{i}' for i in range(24)) + ' '
        high = self.grade(session, [answer]).json()
        graded = high['answers'][0]
        self.assertEqual(graded['matched_terms'], ['sorting'])
        self.assertEqual([c['points_awarded'] for c in graded['result']['criterion_scores']], [10, 10, 10])
        self.assertNotIn('follow_up_prompt', graded)
        self.assertEqual(high['overall']['letter_grade'], 'A+')
        self.assertEqual(high['next_difficulty'], 'hard')
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 35)
        row = query('SELECT transcript, feedback FROM viva_sessions WHERE id=?', [session['session_id']])[0]
        self.assertEqual(row[0], 'Q: Explain sorting.\nA: ' + answer.strip() + '\n')
        self.assertEqual(json.loads(row[1])['results'][0]['score'], 100)
        history = self.client.get('/viva/sessions', headers=self.headers).json()['sessions']
        item = next(h for h in history if h['id'] == session['session_id'])
        self.assertEqual((item['mode'], item['score'], item['letter_grade']), ('voice', 100, 'A+'))

    def test_partial_credit_and_follow_up(self):
        with patch('app.viva.generate_json', return_value={'questions': [{'question': 'Define database indexes.'}]}):
            session = self.start(topic_name='Databases', count=1).json()
        self.assertEqual(session['generation_mode'], 'llm')
        result = self.grade(session, ['database stores many useful records']).json()
        graded = result['answers'][0]
        self.assertEqual(graded['matched_terms'], ['database'])
        self.assertEqual([c['points_awarded'] for c in graded['result']['criterion_scores']], [5, 2, 10])
        self.assertIn('indexes', graded['follow_up_prompt'])
        self.assertEqual(result['overall']['percentage'], 52)
        self.assertEqual(result['next_difficulty'], 'moderate')
