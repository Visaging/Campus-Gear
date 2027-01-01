import time
from unittest.mock import patch

import bcrypt
from jose import jwt

from app.config import jwt_secret
from app.db import execute
from tests.support import ApiCase


class LegacyIdentity(ApiCase):
    def test_existing_bcrypt_login_and_legacy_claims(self):
        hashed = bcrypt.hashpw(b'test-only', bcrypt.gensalt(rounds=4)).decode()
        execute('UPDATE users SET password_hash=? WHERE id=?', [hashed, self.uid])
        body = {'email': ' student-1@example.com ', 'password': 'test-only'}
        response = self.client.post('/auth/login', json=body)
        self.assertEqual(response.status_code, 200)
        self.assertRegex(response.json()['refresh_token'], r'^[a-f0-9]{64}$')
        claims = jwt.decode(response.json()['access_token'], jwt_secret(), algorithms=['HS256'])
        self.assertEqual(claims['sub'], self.uid)
        self.assertAlmostEqual(claims['exp'] - time.time(), 7 * 86400, delta=5)
        body['password'] = 'wrong'
        self.assertEqual(self.client.post('/auth/login', json=body).status_code, 401)

    def test_missing_expired_and_invalid_authorization(self):
        def token(claims):
            return 'Bearer ' + jwt.encode(claims, jwt_secret(), algorithm='HS256')
        for header in ('', 'Basic abc', 'Bearer invalid', token({'sub': self.uid}),
                       token({'sub': self.uid, 'exp': 1}), token({'exp': int(time.time()) + 30})):
            response = self.client.get('/auth/me', headers={'Authorization': header})
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.json(), {'error': 'missing or invalid Authorization token'})

    def test_identity_survives_temporarily_unavailable_portal(self):
        from app.auth import fetch_one
        def lookup(sql, params):
            if 'portal_accounts' in sql:
                raise RuntimeError('offline')
            return fetch_one(sql, params)
        with patch('app.auth.fetch_one', side_effect=lookup):
            result = self.client.get('/auth/me', headers=self.headers)
        self.assertEqual(result.json()['id'], self.uid)
        self.assertEqual(result.json()['full_name'], '')

    def test_invalid_registration_and_password_byte_length(self):
        body = {'email': 'valid@example.com', 'name': 'New', 'password': 'test-only'}
        for invalid in ({'email': 'invalid'}, {'name': '  '}, {'name': 'x'*101},
                        {'password': 'short'}, {'password': 'é' * 37}):
            response = self.client.post('/auth/register', json=body | invalid)
            self.assertEqual(response.status_code, 400)
            self.assertNotIn('test-only', response.text)
        self.assertEqual(self.client.post('/auth/login', json=body | {'password': 'é' * 37}).status_code, 400)
