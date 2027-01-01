import unittest

from app.main import app
from app.db import execute
from tests.support import ApiCase

# Freeze the client contract independently of any legacy source files.
GET = '''/health /auth/me /share/{slug} /pyq /pyq/topics/{course_id} /pyq/{course_id}
/gap/report /streak /viva/sessions /toast/metrics /profile /quests /opportunities
/pass /resumes /resume/autofill /resume/{id} /gigs /sprints /campus/buildings
/guessr/leaderboard /cal/events /cal/export.ics /portal/snapshot /portal/status
/portal/captcha /uploads /uploads/{id}'''
POST = '''/auth/register /auth/login /share /pyq/upload /pyq/syllabus /pyq/upload-file
/pyq/upload-files /pyq/syllabus-file /pyq/batch-upload /pyq/ai-topic-summary
/pyq/ai-mock-paper /gap/marks /gap/from-portal /gap/fix-plan /streak/checkin
/streak/freeze /streak/perks/{perk_id} /viva/session /viva/grade /toast/record
/profile /quests/generate /quest/complete /opportunities/apply /opportunities/ai-match-explain
/pass/generate /pass/claim /resume/generate /resume/ai-summary /gig/profile /gig/estimate
/gig/bookmark /gig/ideas/generate /sprint/join /sprint/day /sprint/ai-challenges /guessr/round
/cal/events /portal/sync /portal/connect /portal/disconnect /portal/attempt-sync /portal/import
/portal/sync-captcha /uploads'''


class Contract(unittest.TestCase):
    def test_all_client_routes(self):
        methods = [(m, r.path) for r in app.routes for m in r.methods]
        for method, paths in [('GET', GET), ('POST', POST)]:
            for path in paths.split():
                with self.subTest(method=method, path=path):
                    self.assertEqual(methods.count((method, path)), 1)


class Identity(ApiCase):
    def test_current_user_with_and_without_portal(self):
        me = self.client.get('/auth/me', headers=self.headers)
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.json()['portal_user_id'], '')
        for number in ('old', 'current'):
            execute('INSERT INTO portal_accounts (id,user_id,portal_user_id,full_name,avatar_url) '
                    'VALUES (?,?,?,?,?)', [number, self.uid, number, 'Full Name', 'photo'])
        self.assertEqual(self.client.get('/auth/me', headers=self.headers).json(), {
            'id': self.uid, 'name': 'Student', 'email': 'student-1@example.com',
            'portal_user_id': 'current', 'full_name': 'Full Name', 'avatar_url': 'photo',
        })

    def test_login(self):
        body = {'email': 'new@example.com', 'name': 'New', 'password': 'test-password'}
        reg = self.client.post('/auth/register', json=body)
        self.assertEqual(reg.status_code, 200)
        self.assertEqual(self.client.post('/auth/register', json=body).status_code, 409)
        tokens = self.client.post('/auth/login', json=body).json()
        self.assertTrue(tokens['refresh_token'])
        me = self.client.get('/auth/me', headers={'Authorization': 'Bearer ' + tokens['access_token']})
        self.assertEqual(me.json()['id'], reg.json()['user_id'])

    def test_auth_error_shape(self):
        result = self.client.get('/auth/me', headers={'Authorization': 'Bearer invalid'})
        self.assertEqual(result.status_code, 401)
        self.assertIn('error', result.json())

    def test_runtime_and_limits(self):
        self.assertEqual(self.client.get('/health').json()['runtime'], 'fastapi')
        response = self.client.post('/pyq/upload', content=b'x' * (1024 * 1024 + 1))
        self.assertEqual(response.status_code, 413)
        response = self.client.get('/health', headers={'Origin': 'https://untrusted.example'})
        self.assertNotIn('access-control-allow-origin', response.headers)
