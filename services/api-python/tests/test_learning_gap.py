import json
from unittest.mock import patch

from app.db import execute, query
from tests.support import ApiCase


class GapTests(ApiCase):
    def setUp(self):
        super().setUp()
        execute("INSERT INTO courses (id,user_id,name) VALUES ('c',?,'Science')", [self.uid])

    def marks(self, topics, headers=None):
        return self.client.post('/gap/marks', headers=headers or self.headers, json={
            'course_id': 'c', 'topics': [dict(topic_name=n, marks=m, max_marks=mx) for n, m, mx in topics],
        })

    def test_validation_before_replacement_and_ownership(self):
        self.assertEqual(self.client.get('/gap/report', headers=self.headers).status_code, 404)
        self.assertEqual(self.marks([('Physics', 3, 5)], self.auth('student-2')).status_code, 404)
        self.assertEqual(self.marks([('Physics', 3, 5)]).status_code, 200)
        for topics, message in [([], 'at least one topic with marks is required'),
                                ([(' ', 1, 2)], 'topic 1: topic_name is required'),
                                ([('x', 1, 0)], 'topic 1: max_marks must be greater than 0'),
                                ([('x', 1, 5), ('y', 3, 2)], 'topic 2: marks must be between 0 and max_marks')]:
            with self.subTest(topics=topics):
                response = self.marks(topics)
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.json()['error'], message)
        self.assertEqual(query('SELECT topic_name FROM internal_marks')[0][0], 'Physics')
        self.assertEqual(self.client.get('/gap/report', headers=self.auth('student-2')).status_code, 404)

    def test_pyq_weights_thresholds_and_latest_snapshot(self):
        execute("INSERT INTO syllabi (id,course_id) VALUES ('s','c')")
        execute("INSERT INTO topics (id,syllabus_id,name) VALUES ('t','s','SQL')")
        execute("INSERT INTO pyq_papers (id,course_id) VALUES ('p','c')")
        for n in range(15):
            execute("INSERT INTO questions (id,pyq_paper_id,topic_id) VALUES (?,'p','t')", [str(n)])
        report = self.marks([(' Math ', 1, 4), (' sql ', 2, 5), ('DBMS', 1, 2), ('Physics', 3, 4)]).json()
        self.assertEqual(report['overall_coverage_pct'], 47.5)
        critical, high = report['weak_topics']
        self.assertEqual(critical, {'topic_id': 't', 'topic_name': 'sql', 'marks_pct': 40,
                                    'weightage_score': 70, 'pyq_count': 15, 'priority': 'Critical'})
        self.assertEqual((high['topic_id'], high['priority'], high['weightage_score']), ('adhoc:math', 'High', 30))
        self.assertEqual(report['strong_topics'][0]['marks_pct'], 75)
        self.assertEqual(report['fix_plan'][0]['action'], 'Immediate: Revise sql PYQs & notes')
        self.assertEqual(report['fix_plan'][1]['estimated_hours'], 3)
        self.assertEqual([c['category'] for c in report['categories']], ['Mathematics', 'Programming', 'Physics'])
        self.assertEqual(self.client.get('/gap/report?course_id=c', headers=self.headers).json(), report)
        newer = self.marks([(str(n), 0, 2) for n in range(6)]).json()
        self.assertEqual(len(newer['fix_plan']), 5)
        self.assertEqual(self.client.get('/gap/report', headers=self.headers).json(), newer)
        self.assertEqual(query('SELECT COUNT(*) FROM internal_marks')[0][0], 6)
        self.assertEqual(query('SELECT COUNT(*) FROM gap_reports')[0][0], 2)
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 40)
        execute("UPDATE gap_snapshots SET report_json='{}'")
        self.assertEqual(self.client.get('/gap/report', headers=self.headers).status_code, 500)

    def test_portal_across_semesters_newest_wins(self):
        execute("INSERT INTO portal_accounts (id,user_id) VALUES ('a',?)", [self.uid])
        payloads = [json.dumps({'semester': 1, 'subjects': [{'name': 'sql', 'marks': 100}]}),
                    json.dumps({'profile': {'semester': ' 1 '},
                                'marks': [{'subject': 'SQL', 'obtained': 8, 'total': 20}],
                                'attendance': [{'course_name': 'SQL', 'semester': 2, 'attendance_pct': 90},
                                               {'course': 'Physics', 'attended': 1, 'delivered': 4},
                                               {'title': 'Math', 'percentage': 110}, {'name': 'skip'}]}), 'bad']
        for n, raw in enumerate(payloads):
            execute("INSERT INTO portal_snapshots (id,portal_account_id,payload) VALUES (?,'a',?)", [str(n), raw])
        self.assertEqual(self.client.post('/gap/from-portal', headers=self.auth('student-2')).status_code, 404)
        report = self.client.post('/gap/from-portal', headers=self.headers).json()
        self.assertEqual(report['course_id'], 'portal-sync-' + self.uid)
        self.assertEqual(report['overall_coverage_pct'], 63.75)
        self.assertEqual([t['topic_name'] for t in report['weak_topics']], ['SQL · Sem 1', 'Physics · Sem 1'])
        self.assertEqual([t['priority'] for t in report['weak_topics']], ['Critical', 'High'])
        self.assertEqual(report['categories'][1], {'category': 'Programming', 'avg_pct': 65,
                                                   'subject_count': 2, 'weak_count': 1, 'status': 'watch'})
        self.assertEqual([s['semester'] for s in report['semesters']], [1, 2])
        self.assertEqual(self.client.get('/gap/report', headers=self.headers).json(), report)
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 20)

    def test_public_plan_with_and_without_ai(self):
        path = '/gap/fix-plan'
        self.assertEqual(self.client.post(path, json={'topics': 'SQL', 'count': 11}).status_code, 400)
        self.assertIn('AI unavailable', self.client.post(path, json={'topics': 'SQL'}).json()['plan'])
        with patch('app.gap.generate_json', return_value={'plan': 'Practice joins'}) as ai:
            response = self.client.post(path, json={'topics': 'SQL', 'count': 2})
            self.assertEqual(response.json(), {'plan': 'Practice joins'})
            self.assertIn('2 prioritized actions', ai.call_args.args[0])
