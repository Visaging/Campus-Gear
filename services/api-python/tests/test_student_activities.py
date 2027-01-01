from unittest.mock import patch

from app.db import execute
from tests.support import ApiCase


class StudentActivities(ApiCase):
    def test_gig_catalog_search_and_shuffle(self):
        data = self.client.get('/gigs', headers=self.headers).json()
        self.assertEqual(data['profiles'], [])
        ideas = data['ideas']
        self.assertEqual(len(ideas), 16)
        self.assertEqual(ideas[0]['price_range'], '₹150–300 per review')
        self.assertTrue(all(len(i['first_steps']) == 4 and len(i['platforms']) == 3 for i in ideas))
        filtered = self.client.get('/gigs', headers=self.headers, params={'category': ' Development ', 'q': 'GITHUB'})
        self.assertEqual([i['title'] for i in filtered.json()['ideas']], ['Python automation scripts'])
        with patch('app.gig.time_ns', return_value=3):
            shuffled = self.client.get('/gigs?category=all&shuffle=true', headers=self.headers).json()['ideas']
        self.assertEqual(shuffled, ideas[3:] + ideas[:3])

    def test_gig_estimates_are_public(self):
        for body, expected in [({'hours': -1}, (88, 110, 143)),
                               ({'hours': 1.125, 'level': 'beginner'}, (198, 248, 322)),
                               ({'hours': 3, 'level': 'Mid', 'rush': True}, (1296, 1620, 2106)),
                               ({'hours': 201, 'level': 'senior'}, (104000, 130000, 169000))]:
            with self.subTest(body=body):
                result = self.client.post('/gig/estimate', json=body).json()
                self.assertEqual(tuple(result[k] for k in ('low_inr', 'mid_inr', 'high_inr')), expected)
                self.assertEqual('+35%' in result['note'], body.get('rush', False))
        self.assertEqual(self.client.post('/gig/estimate', json={}).status_code, 422)

    def test_gig_profiles_bookmarks_and_isolation(self):
        body = {'skill': ' Python ', 'packages': [' '] + [' Pro '] * 12, 'pricing': ' 500 '}
        profile = self.client.post('/gig/profile', json=body, headers=self.headers).json()['profile']
        self.assertEqual((profile['skill'], profile['packages'], profile['pricing']), ('Python', ['Pro'] * 10, '500'))
        self.assertTrue(profile['created_at'])
        self.assertFalse(profile['is_bookmarked'])
        second = self.client.post('/gig/profile', headers=self.headers, json={'skill': 'Writing'}).json()['profile']
        execute('UPDATE gig_profiles SET packages=?,pricing=NULL WHERE id=?', ['["p",42]', second['id']])
        bookmark = {'profile_id': ' ' + profile['id']}
        other = self.auth('student-2')
        self.assertEqual(self.client.post('/gig/bookmark', json=bookmark, headers=other).status_code, 404)
        self.assertEqual(self.client.get('/gigs', headers=other).json()['profiles'], [])
        for marked in (True, False):
            result = self.client.post('/gig/bookmark', json=bookmark, headers=self.headers).json()
            self.assertEqual(result, {'profile_id': profile['id'], 'is_bookmarked': marked})
            profiles = self.client.get('/gigs', headers=self.headers).json()['profiles']
            self.assertEqual(profiles[0 if marked else 1], {**profile, 'is_bookmarked': marked})
            self.assertEqual(profiles[1 if marked else 0], second)

    def test_sprint_catalog_and_join_bounds(self):
        data = self.client.get('/sprints', headers=self.headers).json()
        self.assertEqual(data['sprints'], [])
        catalog = data['challenges']
        self.assertEqual(len(catalog), 48)
        self.assertEqual({c['level'] for c in catalog}, {'beginner', 'intermediate', 'experienced', 'hacker'})
        self.assertEqual(catalog[0]['resource_url'],
                         'https://www.youtube.com/results?search_query=7-day+portfolio+website+playlist+full+course')
        self.assertEqual(catalog[2]['resource_url'], 'https://roadmap.sh')
        self.assertIn('striver+a2z+dsa', catalog[8]['resource_url'])
        for length, expected in [(0, 7), (None, 30), (500, 120)]:
            body = {'challenge_name': ' My build ', 'total_days': length}
            sprint = self.client.post('/sprint/join', json=body, headers=self.headers).json()['sprint']
            self.assertEqual((sprint['total_days'], sprint['challenge_name'], sprint['logs']), (expected, 'My build', []))
            self.assertIsNone(sprint['completed_at'])

    def test_sprint_progress_logs_proof_and_xp(self):
        joined = self.client.post('/sprint/join', json={'challenge_name': 'Build', 'total_days': 7}, headers=self.headers)
        sid = joined.json()['sprint']['id']
        body = {'sprint_id': sid}
        other = self.auth('student-2')
        self.assertEqual(self.client.post('/sprint/day', json=body, headers=other).status_code, 404)
        self.assertEqual(self.client.get('/sprints', headers=other).json()['sprints'], [])
        hashes = set()
        for day, (words, feedback) in enumerate([(1, 'Logged!'), (15, 'Good written'), (1, 'Proof link'),
                                                 (10, 'Solid progress'), (20, 'Strong verified'),
                                                 (1, 'Proof link'), (1, 'Proof link')], 1):
            body.update(note=' work' * words, project_url=' https://example.com/ ' if day == 3 else ' ')
            result = self.client.post('/sprint/day', json=body, headers=self.headers).json()
            sprint = result['sprint']
            self.assertEqual((result['day_logged'], sprint['day_completed']), (day, day))
            self.assertEqual((result['just_completed'], sprint['is_completed']), (day == 7, day == 7))
            self.assertTrue(result['feedback'].startswith(feedback))
            log = sprint['logs'][0]
            self.assertEqual((log['day'], log['note'], log['proof_hash']), (day, body['note'].strip(), result['proof_hash']))
            self.assertRegex(log['proof_hash'], '^[0-9a-f]{16}$')
            hashes.add(log['proof_hash'])
            self.assertEqual(log['project_url'], 'https://example.com/' if day >= 3 else '')
        self.assertEqual(len(hashes), 7)
        self.assertTrue(sprint['completed_at'])
        self.assertEqual([l['day'] for l in sprint['logs']], list(range(7, 0, -1)))
        self.assertEqual(self.client.get('/sprints', headers=self.headers).json()['sprints'], [sprint])
        rejected = self.client.post('/sprint/day', json=body, headers=self.headers)
        self.assertEqual((rejected.status_code, rejected.json()['error']), (400, 'sprint already completed'))
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 190)
