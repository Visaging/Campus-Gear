"""Offline HTTP contract, including actual multi-event ASGI requests."""

import asyncio
from unittest.mock import patch

import httpx

from tests.support import ApiCase


MIB = 1024 * 1024
ORIGIN = 'https://campus-gear.pages.dev'
UPLOADS = ('/pyq/upload-file', '/pyq/upload-files', '/pyq/syllabus-file', '/pyq/batch-upload')


class HttpPolicy(ApiCase):
    def assert_error(self, response, status):
        self.assertEqual(response.status_code, status)
        self.assertEqual(set(response.json()), {'error'})
        self.assertIsInstance(response.json()['error'], str)
        self.assertTrue(response.json()['error'])

    def assert_limited(self, response):
        self.assert_error(response, 429)
        self.assertEqual(response.json()['error'], 'too many requests — please slow down and try again shortly')
        self.assertIn(int(response.headers['Retry-After']), range(1, 61))

    def test_cors_origins_and_preflight(self):
        requested = {'authorization', 'content-type', 'cache-control', 'pragma'}
        preflight = {'Access-Control-Request-Method': 'POST',
                     'Access-Control-Request-Headers': ', '.join(sorted(requested))}
        for origin in (ORIGIN, 'http://localhost:3000', 'http://localhost:3001'):
            with self.subTest(origin=origin):
                headers = {'Origin': origin}
                response = self.client.get('/health', headers=headers)
                self.assertEqual(response.headers['Access-Control-Allow-Origin'], origin)
                response = self.client.options('/auth/login', headers=headers | preflight)
                self.assertTrue(response.is_success)
                self.assertEqual(response.headers['Access-Control-Allow-Origin'], origin)
                allowed = response.headers['Access-Control-Allow-Headers'].lower().split(',')
                self.assertLessEqual(requested, {h.strip() for h in allowed})
                methods = response.headers['Access-Control-Allow-Methods'].split(',')
                self.assertEqual({m.strip() for m in methods}, {'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'})
        for origin in (ORIGIN + '.example.org', 'http://campus-gear.pages.dev', 'http://localhost:3002'):
            headers = {'Origin': origin}
            self.assertNotIn('Access-Control-Allow-Origin', self.client.get('/health', headers=headers).headers)
            denied = self.client.options('/auth/login', headers=headers | preflight)
            self.assertNotIn('Access-Control-Allow-Origin', denied.headers)
            self.assert_error(denied, 400)

    def test_upload_allowance_is_scoped_and_checked_before_auth(self):
        body = b'{}'.ljust(MIB + 1)
        for path in ('/pyq/upload', '/pyq/syllabus', '/pyq/upload-file-extra'):
            with self.subTest(path=path):
                response = self.client.post(path, content=body, headers={'Origin': ORIGIN})
                self.assert_error(response, 413)
                self.assertEqual(response.headers['Access-Control-Allow-Origin'], ORIGIN)
        for path in UPLOADS:
            with self.subTest(path=path):
                # Invalid metadata reaches the router, never the document processor.
                headers = self.headers | {'Content-Type': 'application/json'}
                self.assert_error(self.client.post(path, content=body, headers=headers), 400)
                oversized = {'Content-Length': str(25 * MIB + 1)}
                self.assert_error(self.client.post(path, content=b'', headers=oversized), 413)

    def test_stream_limits_and_replay(self):
        # Unlike sync TestClient, ASGITransport delivers each yield as its own request event.
        async def chunks(parts):
            for part in parts:
                yield part

        async def exercise():
            transport = httpx.ASGITransport(app=self.client.app)
            headers = self.headers | {'Content-Type': 'application/json'}
            async with httpx.AsyncClient(transport=transport, base_url='http://testserver', headers=headers) as client:
                parts = [b'{"hours":', b'1}'.ljust(MIB - len(b'{"hours":'))]
                result = await client.post('/gig/estimate', content=chunks(parts))
                self.assertEqual(result.json()['mid_inr'], 220)
                for extra in ({}, {'Content-Length': '1'}):
                    result = await client.post('/gig/estimate', content=chunks(parts + [b' ']), headers=extra)
                    self.assert_error(result, 413)
                # Even a handler that never consumes a request body is subject to the limit.
                result = await client.request('GET', '/health', content=chunks(parts + [b' ']))
                self.assert_error(result, 413)
                upload = [b'{}'.ljust(MIB)] + [b' ' * MIB] * 24
                self.assert_error(await client.post(UPLOADS[0], content=chunks(upload)), 400)
                self.assert_error(await client.post(UPLOADS[0], content=chunks(upload + [b' '])), 413)

        asyncio.run(exercise())

    def test_global_limit_uses_peer_not_forwarding_headers_and_resets(self):
        for i in range(240):
            headers = {'X-Forwarded-For': f'192.0.2.{i}', 'X-Real-IP': f'192.0.2.{i}'}
            self.assertEqual(self.client.get('/health', headers=headers).status_code, 200)
        blocked = self.client.get('/health', headers={'Origin': ORIGIN})
        self.assert_limited(blocked)
        self.assertEqual(blocked.headers['Access-Control-Allow-Origin'], ORIGIN)
        self.assert_limited(self.client.get('/auth/me', headers=self.headers))

        async def other_peer():
            transport = httpx.ASGITransport(app=self.client.app, client=('192.0.2.250', 8000))
            async with httpx.AsyncClient(transport=transport, base_url='http://testserver') as client:
                return await client.get('/health')

        self.assertEqual(asyncio.run(other_peer()).status_code, 200)
        self.client.app.state.reset_limits()
        self.assertEqual(self.client.get('/health').status_code, 200)

    def test_credential_routes_share_one_fixed_window(self):
        with patch('app.http_policy.monotonic', return_value=100.0) as clock:
            for path in ('/auth/register', '/auth/login', '/portal/connect'):
                response = self.client.post(path, json={'password': {}})
                self.assertIn(response.status_code, (400, 422))
            for _ in range(17):
                self.assertEqual(self.client.get('/auth/me', headers=self.headers).status_code, 200)
            self.assert_limited(self.client.post('/portal/connect', json={}))
            self.assertEqual(self.client.get('/health').status_code, 200)
            clock.return_value = 159.75
            blocked = self.client.get('/auth/me', headers=self.headers)
            self.assert_limited(blocked)
            self.assertEqual(blocked.headers['Retry-After'], '1')
            clock.return_value = 160.0
            self.assertEqual(self.client.get('/auth/me', headers=self.headers).status_code, 200)
            for _ in range(19):
                self.assert_error(self.client.post('/portal/connect', json={'password': {}}), 400)
            self.assert_limited(self.client.post('/auth/login', json={}))
            self.client.app.state.reset_limits()
            self.assertEqual(self.client.get('/auth/me', headers=self.headers).status_code, 200)

    def test_not_found_and_intentional_route_errors(self):
        response = self.client.get('/no-such-route')
        self.assertEqual((response.status_code, response.json()), (404, {'error': 'not found'}))
        response = self.client.post('/gig/bookmark', headers=self.headers, json={'profile_id': 'missing'})
        self.assertEqual((response.status_code, response.json()), (404, {'error': 'gig profile not found'}))
        response = self.client.post('/profile', headers=self.headers, json={'year': 7})
        self.assertEqual((response.status_code, response.json()), (400, {'error': 'year must be between 0 and 6'}))
        response = self.client.post('/viva/session', headers=self.headers, json={'mode': 'x' * 17})
        self.assert_error(response, 400)
        self.assertEqual(response.json()['error'], "mode must be 'text' or 'voice'")
        wrong_method = self.client.post('/health')
        self.assert_error(wrong_method, 405)
        self.assertIn('GET', wrong_method.headers['Allow'])

    def test_validation_never_echoes_input(self):
        marker = 'private-test-value'
        for payload in ({}, {'hours': marker}, {'password': marker}):
            response = self.client.post('/gig/estimate', json=payload)
            self.assert_error(response, 422)
            self.assertNotIn(marker, response.text)
        response = self.client.post('/portal/connect', json={'password': [marker]})
        self.assert_error(response, 400)
        self.assertNotIn(marker, response.text)
        response = self.client.post('/share', headers=self.headers, json={
            'share_type': "invalid'\n" + marker, 'owner_id': self.uid, 'ref_id': self.uid,
        })
        self.assert_error(response, 400)
        self.assertIn('mock_paper, gap_report', response.json()['error'])
        self.assertNotIn(marker, response.text)
        response = self.client.get('/uploads', params={'status': marker}, headers=self.headers)
        self.assert_error(response, 400)
        self.assertNotIn(marker, response.text)
        response = self.client.get('/uploads/' + marker, headers=self.headers)
        self.assert_error(response, 404)
        self.assertNotIn(marker, response.text)
        response = self.client.post('/gig/estimate', content='{"hours":"' + marker + '",',
                                    headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + marker})
        self.assert_error(response, 400)
        self.assertNotIn(marker, response.text)
