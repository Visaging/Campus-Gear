"""Offline API compatibility, account ownership, and saved sign-in preferences."""
from unittest.mock import patch

from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305

from app.db import execute, fetch_one
from tests.support import ApiCase


class PortalTests(ApiCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch('requests.Session.send', side_effect=AssertionError('offline only')))
        self.credentials = {'portal_user_id': '26BCS00001', 'password': 'test-only example!'}

    def post(self, endpoint, data):
        response = self.client.post('/portal/' + endpoint, headers=self.headers, json=data)
        self.assertEqual(response.status_code, 200, endpoint)
        return response.json()

    def snapshot(self):
        response = self.client.get('/portal/snapshot', headers=self.headers)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def credential(self, uid=None):
        return fetch_one('SELECT encrypted_creds FROM portal_accounts WHERE user_id=?',
                         [uid or self.uid])['encrypted_creds']

    def test_requires_auth(self):
        for endpoint in ('status', 'snapshot', 'captcha'):
            self.assertEqual(self.client.get('/portal/' + endpoint).status_code, 401)
        for endpoint, body in [('connect', self.credentials), ('disconnect', {}), ('attempt-sync', {}),
                               ('sync', {'snapshot_type': 'marks', 'payload': []}),
                               ('import', {'snapshot_type': 'marks', 'raw_text': 'Math|9'}),
                               ('sync-captcha', dict(self.credentials, captcha_nonce='x', captcha_answer='x'))]:
            self.assertEqual(self.client.post('/portal/' + endpoint, json=body).status_code, 401)
        invalid = self.client.post('/portal/connect', json=dict(self.credentials, stay_logged_in=True),
                                   headers={'Authorization': 'Bearer invalid'})
        self.assertEqual(invalid.status_code, 401)

    def test_lifecycle_and_worker_format(self):
        status = self.client.get('/portal/status', headers=self.headers).json()
        self.assertEqual(status['adapter'], 'CUIMS')
        self.assertFalse(status['automated'])
        empty = {'account': None, 'snapshots': [], 'credential_health': 'disconnected',
                 'diff_summary': 'No portal snapshots synced yet.'}
        self.assertEqual(self.snapshot(), empty)
        self.assertEqual(self.post('disconnect', {}), {'cleared': True})
        self.assertFalse(self.post('attempt-sync', {})['automated'])
        self.assertEqual(self.snapshot(), empty)
        link = self.post('connect', self.credentials)
        self.assertTrue(link['synced'])
        self.assertEqual(set(link), {'portal_account_id', 'synced'})
        sealed = self.credential()
        data = bytes.fromhex(sealed)
        cipher = ChaCha20Poly1305(bytes.fromhex('ab' * 32))
        self.assertEqual(cipher.decrypt(data[:12], data[12:], None), self.credentials['password'].encode())
        self.assertFalse(self.post('connect', {'portal_user_id': '', 'password': ''})['synced'])
        self.assertEqual(self.credential(), sealed)
        self.assertEqual(self.snapshot()['credential_health'], 'manual_only')
        self.assertEqual(self.post('attempt-sync', {})['sync_status'], 'captcha_required')
        result = self.post('import', {'snapshot_type': ' attendance ',
                                      'raw_text': 'Math | 81% | Sem 2\nPhysics\t77\nEnglish,80.5%'})
        self.assertEqual(result['parsed_count'], 3)
        self.assertEqual(result['preview']['records'][0], {'subject': 'Math', 'semester': 2, 'attendance_pct': 81})
        snap = self.snapshot()
        self.assertEqual(snap['account']['id'], link['portal_account_id'])
        self.assertEqual(snap['account']['portal_user_id'], self.credentials['portal_user_id'])
        self.assertEqual(snap['credential_health'], 'captcha_needed')
        self.assertEqual(snap['snapshots'][0]['payload'], result['preview'])
        self.assertNotIn(sealed, str(snap))
        self.assertNotIn(self.credentials['password'], str(snap))
        other = self.auth('student-2')
        self.assertEqual(self.client.get('/portal/snapshot', headers=other).json(), empty)
        self.client.post('/portal/disconnect', headers=other)
        self.assertEqual(self.credential(), sealed)
        self.assertTrue(self.post('disconnect', {})['cleared'])
        self.assertEqual(self.credential(), '')
        self.assertEqual(self.snapshot()['credential_health'], 'idle')
        self.assertEqual(self.snapshot()['snapshots'], snap['snapshots'])

    def test_sync_diffs_and_latest_twenty(self):
        initial = self.post('sync', {'portal_user_id': 'Example', 'snapshot_type': ' marks ', 'payload': False})
        self.assertEqual(initial['snapshot_type'], 'marks')
        self.assertTrue(initial['captured_at'])
        snap = self.snapshot()
        self.assertIs(snap['snapshots'][0]['payload'], False)
        self.assertEqual(snap['account']['portal_name'], 'CUIMS')
        self.assertEqual(snap['diff_summary'], 'Initial snapshot captured (0 records).')
        for count, expected in [(2, '+2 records added since previous sync (2 total).'),
                                (2, 'Unchanged since previous sync (2 records).'),
                                (1, '-1 records since previous sync (1 total).')]:
            result = self.post('sync', {'snapshot_type': 'attendance', 'portal_user_id': '  ',
                                        'payload': {'records': [0] * count}})
            self.assertEqual(result['portal_account_id'], initial['portal_account_id'])
            self.assertEqual(self.snapshot()['diff_summary'], expected)
        self.assertEqual(self.snapshot()['account']['portal_user_id'], 'Example')
        for i in range(21):
            execute("INSERT INTO portal_snapshots(id,portal_account_id,payload,captured_at) "
                    "VALUES (?, ?, ?, '2099-01-01')", [str(i), initial['portal_account_id'], 'broken' if i == 20 else str(i)])
        recent = self.snapshot()['snapshots']
        self.assertEqual([s['payload'] for s in recent], [None] + list(range(19, 0, -1)))

    def test_invalid_import_and_sync_leave_no_account(self):
        for endpoint, body in [('import', {'snapshot_type': 'marks', 'raw_text': '   '}),
                               ('import', {'snapshot_type': ' ', 'raw_text': 'text'}),
                               ('sync', {'snapshot_type': 'marks', 'payload': None}),
                               ('sync', {'snapshot_type': '  ', 'payload': {}})]:
            response = self.client.post('/portal/' + endpoint, headers=self.headers, json=body)
            self.assertEqual(response.status_code, 400)
        self.assertIsNone(self.snapshot()['account'])

    def test_import_previews_and_preserve_custom_profile(self):
        for kind, field, text in [('marks', 'marks', 'Algorithms | 14/20 | A | Sem 2'),
                                  ('education', 'qualifications', '12th,School,2025,91.5%')]:
            preview = self.post('import', {'snapshot_type': kind, 'raw_text': text})['preview']
            self.assertEqual(preview['records'], preview[field])
        body = {'snapshot_type': 'profile', 'raw_text': 'B.E. Computer Science\nCGPA: 8.64'}
        profile = self.post('import', body)['preview']['profile']
        self.assertEqual((profile['branch'], profile['cgpa']), ('CSE', 8.64))
        self.post('import', dict(body, raw_text='MBA\nCGPA | 9.32'))
        row = fetch_one('SELECT branch,cgpa FROM users WHERE id=?', [self.uid])
        self.assertEqual((row['branch'], row['cgpa']), ('CSE', 8.64))

    def test_direct_app_sign_in_checks_password_and_respects_storage_choice(self):
        body = dict(self.credentials, stay_logged_in=True)
        response = self.client.post('/portal/connect', json=body)
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertTrue(result['refresh_token'])
        self.assertNotIn(body['password'], response.text)
        self.headers = {'Authorization': 'Bearer ' + result['access_token']}
        uid = result['user']['id']
        self.assertEqual(self.snapshot()['account']['sync_status'], 'manual')
        sealed = self.credential(uid)
        self.assertTrue(sealed)
        bad = self.client.post('/portal/connect', json=dict(body, password='wrong-example'))
        self.assertEqual(bad.status_code, 401)
        self.assertEqual(self.credential(uid), sealed)
        again = self.client.post('/portal/connect', json=dict(body, stay_logged_in=False,
                                                              portal_user_id=body['portal_user_id'].lower()))
        self.assertEqual(again.json()['user']['id'], uid)
        self.assertEqual(self.credential(uid), '')

    def test_direct_sign_in_cannot_claim_a_linked_app_user(self):
        self.post('connect', self.credentials)
        self.post('sync', {'snapshot_type': 'marks', 'payload': {'records': [1]}})
        original = self.credential()
        body = dict(self.credentials, stay_logged_in=False, password='another-test-password')
        response = self.client.post('/portal/connect', json=body)
        self.assertEqual(response.status_code, 200)
        self.assertNotEqual(response.json()['user']['id'], self.uid)
        self.assertEqual(self.credential(), original)
        self.headers = {'Authorization': 'Bearer ' + response.json()['access_token']}
        self.assertFalse(self.snapshot()['snapshots'])
        self.assertFalse(self.credential(response.json()['user']['id']))
        self.post('disconnect', {})

    def test_secret_validation_does_not_echo_input(self):
        for value in ('test-only' * 40, 'é' * 37):
            response = self.client.post('/portal/connect', json=dict(self.credentials, password=value,
                                                                    stay_logged_in=True))
            self.assertEqual(response.status_code, 400)
            self.assertNotIn(value, str(response.json()))

    def test_bad_request_shapes_and_limits_do_not_write_or_echo_secrets(self):
        for endpoint, data in [('connect', [self.credentials]), ('connect', {'password': self.credentials}),
                               ('connect', dict(self.credentials, consent=1)),
                               ('attempt-sync', {'portal_name': 'x' * 101}),
                               ('import', {'snapshot_type': 'profile', 'raw_text': 'x' * 500001}),
                               ('sync', {'snapshot_type': 'x' * 65, 'payload': True})]:
            response = self.client.post('/portal/' + endpoint, headers=self.headers, json=data)
            self.assertEqual(response.status_code, 400)
            self.assertNotIn(self.credentials['password'], response.text)
        self.assertIsNone(self.snapshot()['account'])

    def test_malformed_json_and_direct_consent_fail_before_registration(self):
        raw = '{"password":"' + self.credentials['password'] + '",'
        for endpoint in ('connect', 'sync-captcha'):
            response = self.client.post('/portal/' + endpoint, content=raw,
                                        headers={**self.headers, 'Content-Type': 'application/json'})
            self.assertEqual(response.status_code, 400)
            self.assertNotIn(self.credentials['password'], response.text)
        for value in (False, 1, None, 'true'):
            result = self.client.post('/portal/connect', json=dict(self.credentials, stay_logged_in=True, consent=value))
            self.assertIn(result.status_code, (400, 403))
            self.assertNotIn(self.credentials['password'], result.text)
        self.assertEqual(fetch_one('SELECT count(*) AS n FROM users')['n'], 2)
        self.assertIsNone(self.snapshot()['account'])

    def test_refused_consent_and_replacing_id(self):
        for options in ({'consent': False}, {'stay_logged_in': 'false'}, {'stay_logged_in': None}):
            rejected = self.client.post('/portal/connect', headers=self.headers, json=dict(self.credentials, **options))
            self.assertIn(rejected.status_code, (400, 403))
            self.assertNotIn(self.credentials['password'], rejected.text)
        self.assertIsNone(self.snapshot()['account'])
        self.post('connect', self.credentials)
        self.post('sync', {'snapshot_type': 'marks', 'portal_user_id': 'Other', 'payload': {}})
        self.assertEqual(self.credential(), '')
