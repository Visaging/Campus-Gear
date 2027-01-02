"""The requests transport is replaced before any CUIMS interaction."""
import json
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import requests

from app.db import execute, fetch_one
from tests.support import ApiCase


LOGIN = '<input name="__VIEWSTATE" value="one">'
CHALLENGE = '''<form action="./Login.aspx?step=two%2B&amp;id=x">
<input name="__VIEWSTATE" value="two"><input name="__VIEWSTATEGENERATOR" value="generator">
<input name="txtLoginPassword"><img id="imgCaptcha" src="/captcha.jpg"></form>'''
HOME_WIDGET = '<table><tr><td>Progress</td><td>50%</td><td>1/2</td></tr></table>'
SUMMARY = '''<script>getReport('example','term-1')</script>
<div class="user-profile-link"><h6>Sam <small class="uid">26BCS00001</small></h6>
<img src="data:image/png;base64,QUJD"></div>'''
ROWS = [{'Code': 'M101', 'Title': 'Math', 'TotalAttended': 8, 'TotalDelivered': 10,
         'name': 'Sam Student', 'Semester': 3, 'CGPA': '8.4'}]


class CaptchaTests(ApiCase):
    def setUp(self):
        super().setUp()
        self.replies = []
        self.calls = []
        self.enterContext(patch.object(requests.Session, 'send', autospec=True, side_effect=self.send))
        self.link = {'portal_user_id': '26BCS00001', 'password': 'offline-only !+&'}
        self.addCleanup(self.client.post, '/portal/disconnect', headers=self.headers)

    def send(self, session, request, **kwargs):
        self.assertEqual(urlsplit(request.url)[:2], ('https', 'students.cuchd.in'))
        self.assertFalse(kwargs['allow_redirects'])
        self.assertTrue(kwargs['timeout'])
        self.calls.append((session, request))
        value = self.replies.pop(0)
        response = requests.Response()
        response.url = request.url
        response.status_code = 200
        if isinstance(value, tuple):
            response.status_code, response.headers['Location'] = value
            value = ''
        response._content = value if isinstance(value, bytes) else value.encode()
        response._content_consumed = True
        return response

    def connect(self, **options):
        result = self.client.post('/portal/connect', headers=self.headers, json=dict(self.link, **options))
        self.assertEqual(result.status_code, 200)

    def stage(self):
        self.replies.extend([LOGIN, CHALLENGE, b'\xff\xd8\xffexample'])
        response = self.client.get('/portal/captcha', headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertIn('no-store', response.headers.get('cache-control', ''))
        self.assertTrue(response.json()['captcha_image'].startswith('data:image/jpeg;base64,'))
        return {'captcha_nonce': response.json()['captcha_nonce'], 'captcha_answer': 'EXAMPLE'}

    def submit(self, data, headers=None):
        return self.client.post('/portal/sync-captcha', headers=headers or self.headers, json=data)

    def test_account_status_tracks_available_credentials_without_fetching_records(self):
        def check(expected):
            with patch('app.portal_store.records', side_effect=AssertionError('unnecessary history read')):
                response = self.client.get('/portal/status', headers=self.headers)
            self.assertEqual(response.status_code, 200)
            status = response.json()
            self.assertEqual(status['verification'], expected)
            self.assertNotIn('snapshots', status)
            self.assertNotIn(self.link['password'], response.text)
            if status['account']:
                self.assertEqual(set(status['account']), {'portal_user_id', 'portal_name', 'sync_status', 'last_sync_at'})
            return status['account']

        self.assertIsNone(check('reconnect'))
        self.connect(stay_logged_in=False)
        self.assertEqual(check('temporary')['portal_user_id'], self.link['portal_user_id'])
        body = self.stage()
        check('temporary')
        self.replies.append(CHALLENGE)
        self.submit(body)
        check('reconnect')
        self.connect(stay_logged_in=True)
        check('saved')
        self.client.post('/portal/disconnect', headers=self.headers)
        self.assertEqual(check('reconnect')['sync_status'], 'idle')
        with patch('app.portal_cuims.monotonic', return_value=10):
            self.connect(stay_logged_in=False)
        with patch('app.portal_cuims.monotonic', return_value=310):
            check('reconnect')
        self.assertEqual(len(self.calls), 4)

    def test_sync_failures_identify_only_the_failed_step_and_reason(self):
        self.connect()
        landing = [(302, '/LandingPage.aspx'), 'private student data']
        home = (302, '/StudentHome.aspx')
        menu = '<table><tr><td>News</td><td>Events</td><td>Links</td></tr></table>'
        wrong_user = '<div class="user-profile-link"><small class="uid">other</small></div>'
        for stage, reason, responses in [
            ('login', 'http_500', [(500, '')]),
            ('login', 'unexpected_page', [(302, '/error.html?private=query'), 'private student data']),
            ('initialization', 'http_503', [*landing, (503, '')]),
            ('summary', 'unexpected_page', [*landing, '{}', CHALLENGE]),
            ('summary', 'unconfirmed', [*landing, '{}', 'private student data']),
            ('summary', 'unconfirmed', [home, menu, '<html>Unavailable</html>']),
            ('summary', 'unconfirmed', [home, HOME_WIDGET, 'Unavailable']),
            ('summary', 'unconfirmed', [home, 'Welcome', menu]),
            ('summary', 'unconfirmed', [(302, '/LandingPage.aspx'), menu, '{}', 'Unavailable']),
            ('dashboard', 'identity_mismatch', [home, wrong_user, SUMMARY, json.dumps(ROWS)]),
            ('report', 'http_500', [*landing, '{}', SUMMARY, (500, '')]),
            ('report', 'invalid_format', [*landing, '{}', SUMMARY, 'private student data']),
            ('dashboard', 'identity_mismatch', [*landing, '{}', SUMMARY.replace('26BCS00001', 'other'), '[]']),
            ('dashboard', 'invalid_rows', [*landing, '{}', SUMMARY, '[{"error":"private"}]']),
        ]:
            with self.subTest(stage=stage, reason=reason):
                body = self.stage()
                self.replies.extend(responses)
                with self.assertLogs('app.portal_transport', level='WARNING') as logs:
                    response = self.submit(body)
                self.assertEqual(response.status_code, 502)
                self.assertEqual([r.getMessage() for r in logs.records],
                                 [f'cuims_response_failed stage={stage} reason={reason}'])
                for secret in [self.link['portal_user_id'], self.link['password'], *body.values(), 'private']:
                    self.assertNotIn(secret, response.text)
                self.assertFalse(self.replies)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_complete_report_call_takes_priority_over_incomplete_call(self):
        self.connect()
        body = self.stage()
        page = "<script>getReport('placeholder')</script>" + SUMMARY
        self.replies.extend([(302, '/LandingPage.aspx'), 'Welcome', '{}', page, json.dumps({'d': json.dumps(ROWS)})])
        response = self.submit(body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['scraped_count'], 1)
        self.assertEqual(json.loads(self.calls[-1][1].body), {'UID': 'example', 'Session': 'term-1'})

    def test_student_home_goes_directly_to_attendance_summary(self):
        self.connect()
        body = self.stage()
        self.replies.extend([(302, '/StudentHome.aspx'), '<html>Welcome</html>', SUMMARY, json.dumps(ROWS)])
        response = self.submit(body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['sync_status'], 'synced')
        self.assertEqual(response.json()['scraped_count'], 1)
        home, summary, report = [request for _, request in self.calls[4:]]
        self.assertEqual(summary.headers['Referer'], home.url)
        self.assertEqual((summary.method, urlsplit(summary.url).path), ('GET', '/frmStudentCourseWiseAttendanceSummary.aspx'))
        self.assertEqual(report.headers['Referer'], summary.url)
        snap = self.client.get('/portal/snapshot', headers=self.headers).json()
        self.assertEqual(snap['snapshots'][0]['payload']['records'][0]['attendance_pct'], 80)

    def test_student_home_with_login_form_still_requires_captcha(self):
        self.connect()
        body = self.stage()
        self.replies.extend([(302, '/StudentHome.aspx'), CHALLENGE])
        response = self.submit(body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['sync_status'], 'captcha_required')
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_student_home_tables_never_replace_summary_records(self):
        self.connect()
        body = self.stage()
        courses = '<table><tr><td>Math</td><td>83%</td><td>9/10</td></tr></table>'
        self.replies.extend([(302, '/StudentHome.aspx'), HOME_WIDGET, SUMMARY + courses, '{"d":"No Data Found"}'])
        self.assertEqual(self.submit(body).status_code, 200)
        snap = self.client.get('/portal/snapshot', headers=self.headers).json()
        self.assertEqual([row['subject'] for row in snap['snapshots'][0]['payload']['records']], ['Math'])

    def test_summary_tables_require_academic_data(self):
        self.connect()
        body = self.stage()
        tables = '''<table><tr><th>Title</th><th>Posted</th><th>Link</th></tr>
        <tr><td>Notice</td><td>Today</td><td>View</td></tr></table>
        <table><tr><th>Folder</th><th>Read</th><th>Unread</th></tr>
        <tr><td>Messages</td><td>3</td><td>2</td></tr></table>
        <table><tr><td>Inbox</td><td>3</td><td>Open</td></tr>
        <tr><td>News</td><td>Events</td><td>2</td></tr>
        <tr><td>Archive</td><td>2026</td><td>12</td></tr>
        <tr><td>Math</td><td>0%</td><td>-</td></tr>
        <tr><td>Physics</td><td>-</td><td>0/10</td></tr>
        <tr><td>Art</td><td>90</td><td>15</td></tr></table>
        <table><tr><th>Course</th><th>Grade</th></tr><tr><td>Music</td><td>A</td></tr></table>'''
        self.replies.extend([(302, '/StudentHome.aspx'), 'Welcome', tables])
        self.assertEqual(self.submit(body).status_code, 200)
        snap = self.client.get('/portal/snapshot', headers=self.headers).json()
        self.assertEqual(snap['snapshots'][0]['payload']['records'], [
            {'subject': 'Math', 'attendance_pct': 0},
            {'subject': 'Physics', 'marks': 0, 'max_marks': 10},
            {'subject': 'Art', 'attendance_pct': 90, 'marks': 15},
            {'subject': 'Music', 'grade': 'A'},
        ])

    def test_reload_needs_only_human_answer_and_saves_profile(self):
        self.connect(stay_logged_in=True)
        execute('UPDATE users SET branch=? WHERE id=?', ['My branch', self.uid])
        body = self.stage()
        self.assertEqual(self.submit(body, self.auth('student-2')).status_code, 400)
        self.assertEqual(len(self.calls), 3)
        self.replies.extend([(302, '/LandingPage.aspx'), '<html>Welcome</html>', '{}', SUMMARY,
                             json.dumps({'d': json.dumps(ROWS)})])
        response = self.submit(body)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['scraped_count'], 1)
        self.assertEqual(len({id(s) for s, _ in self.calls}), 1)
        login = self.calls[3][1]
        self.assertTrue(login.url.endswith('?step=two%2B&id=x'))
        self.assertEqual(parse_qs(login.body)['txtcaptcha'], ['EXAMPLE'])
        self.assertEqual(parse_qs(login.body)['txtLoginPassword'], [self.link['password']])
        self.assertEqual(json.loads(self.calls[-1][1].body), {'UID': 'example', 'Session': 'term-1'})
        self.assertEqual(self.submit(body).status_code, 400)
        snap = self.client.get('/portal/snapshot', headers=self.headers).json()
        self.assertEqual(snap['credential_health'], 'healthy')
        self.assertEqual(snap['snapshots'][0]['payload']['records'][0]['attendance_pct'], 80)
        student = fetch_one('SELECT name,semester,year,branch,cgpa FROM users WHERE id=?', [self.uid])
        self.assertEqual(student, {'name': 'Student', 'semester': 3, 'year': 2, 'branch': 'My branch', 'cgpa': 8.4})
        account = fetch_one('SELECT full_name,avatar_url FROM portal_accounts WHERE user_id=?', [self.uid])
        self.assertEqual(account, {'full_name': 'Sam Student', 'avatar_url': 'data:image/png;base64,QUJD'})

    def test_unsaved_password_is_for_one_interactive_login_only(self):
        self.connect(stay_logged_in=False)
        body = self.stage()
        self.replies.append(CHALLENGE)
        response = self.submit(dict(body, **self.link))
        self.assertEqual(response.json()['sync_status'], 'captcha_required')
        self.assertFalse(response.json()['automated'])
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)
        self.assertEqual(len(self.calls), 4)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_no_authentication_on_invalid_input_or_disconnect(self):
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)
        self.connect()
        body = self.stage()
        self.assertEqual(self.submit(dict(body, captcha_answer='   ')).status_code, 400)
        self.client.post('/portal/disconnect', headers=self.headers)
        self.assertEqual(self.submit(body).status_code, 400)
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)
        self.assertEqual(len(self.calls), 3)

    def test_reconnect_revokes_pending_challenge_and_password(self):
        self.connect()
        body = self.stage()
        self.connect(stay_logged_in=False)
        self.assertEqual(self.submit(body).status_code, 400)
        self.assertFalse(fetch_one('SELECT encrypted_creds FROM portal_accounts WHERE user_id=?',
                                   [self.uid])['encrypted_creds'])
        new = self.stage()
        self.replies.append(CHALLENGE)
        self.assertEqual(self.submit(new).json()['sync_status'], 'captcha_required')
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)

    def test_manual_identity_change_retires_unsaved_session(self):
        self.connect(stay_logged_in=False)
        body = self.stage()
        session = self.calls[0][0]
        with patch.object(session, 'close', wraps=session.close) as close:
            for portal_id in ('Other', self.link['portal_user_id']):
                result = self.client.post('/portal/sync', headers=self.headers,
                                          json={'portal_user_id': portal_id, 'snapshot_type': 'marks', 'payload': {}})
                self.assertEqual(result.status_code, 200)
            close.assert_called_once()
        self.assertEqual(self.submit(body).status_code, 400)
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)
        self.assertEqual(len(self.calls), 3)

    def test_legacy_fields_cannot_change_staged_identity_or_password(self):
        self.connect()
        body = self.stage()
        self.assertEqual(self.submit(dict(body, portal_user_id='Other')).status_code, 400)
        self.replies.append(CHALLENGE)
        result = self.submit(dict(body, portal_user_id=self.link['portal_user_id'], password='ignored'))
        self.assertEqual(result.json()['sync_status'], 'captcha_required')
        self.assertEqual(parse_qs(self.calls[-1][1].body)['txtLoginPassword'], [self.link['password']])

    def test_mobile_empty_password_uses_saved_credential(self):
        self.connect()
        body = self.stage()
        self.replies.append(CHALLENGE)
        response = self.submit(dict(body, portal_user_id=self.link['portal_user_id'], password=''))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(parse_qs(self.calls[-1][1].body)['txtLoginPassword'], [self.link['password']])

    def test_disconnect_while_staging_discards_image_and_closes_session(self):
        from app import portal_transport

        self.connect()
        stage = portal_transport.stage

        def disconnect_before_publish(*args):
            prompt = stage(*args)
            self.client.post('/portal/disconnect', headers=self.headers)
            return prompt

        self.replies.extend([LOGIN, CHALLENGE, b'GIF8example'])
        with patch.object(portal_transport, 'stage', side_effect=disconnect_before_publish), \
                patch.object(requests.Session, 'close', autospec=True) as close:
            response = self.client.get('/portal/captcha', headers=self.headers)
            self.assertEqual(response.status_code, 409)
            self.assertNotIn('captcha_nonce', response.text)
            close.assert_called_once_with(self.calls[0][0])
        self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)

    def test_reconnect_while_submitting_cannot_save_old_dashboard(self):
        from app import portal_transport

        self.connect(stay_logged_in=False)
        body = self.stage()
        self.replies.extend([(302, '/LandingPage.aspx'), 'Welcome', '{}', SUMMARY, json.dumps(ROWS)])
        submit = portal_transport.submit

        def reconnect_before_save(*args, **kwargs):
            dashboard = submit(*args, **kwargs)
            self.connect(stay_logged_in=False)
            return dashboard

        with patch.object(portal_transport, 'submit', side_effect=reconnect_before_save):
            self.assertEqual(self.submit(body).status_code, 409)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])
        self.stage()  # Replacing the old interaction must not discard the new one.

    def test_malformed_report_cannot_confirm_login(self):
        self.connect()
        body = self.stage()
        self.replies.extend([(302, '/LandingPage.aspx'), 'Welcome', '{}', SUMMARY, CHALLENGE])
        self.assertEqual(self.submit(body).status_code, 502)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_wrong_dashboard_identity_or_error_rows_cannot_be_saved(self):
        self.connect()
        for page, report in [(SUMMARY.replace('26BCS00001', '26BCS00002'), ROWS),
                             (SUMMARY, [{'error': 'unexpected'}])]:
            body = self.stage()
            self.replies.extend([(302, '/LandingPage.aspx'), 'Welcome', '{}', page, json.dumps(report)])
            self.assertEqual(self.submit(body).status_code, 502)
            self.replies.clear()  # Identity mismatch can be detected before fetching the report.
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_failed_staging_closes_session_and_does_not_echo_private_url(self):
        self.connect()
        with patch.object(requests.Session, 'close', autospec=True) as close:
            self.replies.extend([LOGIN, CHALLENGE, b'not an image'])
            response = self.client.get('/portal/captcha', headers=self.headers)
            self.assertEqual(response.status_code, 502)
            self.assertNotIn('step=two', response.text)
            close.assert_called_once_with(self.calls[0][0])

    def test_unexpected_landing_does_not_create_a_snapshot(self):
        self.connect()
        body = self.stage()
        self.replies.extend([(302, '/error.html'), '<html>Not signed in</html>'])
        result = self.submit(body)
        self.assertFalse(result.is_success and result.json().get('automated'))
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])
        self.assertEqual(len(self.calls), 5)

    def test_expiry_and_corrupt_saved_record(self):
        self.connect()
        with patch('app.portal_cuims.monotonic', return_value=10):
            body = self.stage()
        with patch('app.portal_cuims.monotonic', return_value=1000):
            self.assertEqual(self.submit(body).status_code, 400)
        execute('UPDATE portal_accounts SET encrypted_creds=? WHERE user_id=?', ['broken-record', self.uid])
        result = self.client.get('/portal/captcha', headers=self.headers)
        self.assertGreaterEqual(result.status_code, 400)
        self.assertNotIn('broken-record', result.text)
        self.assertEqual(len(self.calls), 3)

    def test_unsaved_password_expires_before_staging(self):
        with patch('app.portal_cuims.monotonic', return_value=10):
            self.connect(stay_logged_in=False)
        with patch('app.portal_cuims.monotonic', return_value=1000):
            self.assertEqual(self.client.get('/portal/captcha', headers=self.headers).status_code, 400)
        self.assertFalse(self.calls)

    def test_new_challenge_replaces_old_and_never_reposts_password(self):
        self.connect()
        before = self.stage()
        latest = self.stage()
        self.assertEqual(self.submit(before).status_code, 400)
        self.replies.append((307, '/other'))
        self.assertEqual(self.submit(latest).status_code, 502)
        self.assertEqual(self.submit(latest).status_code, 400)
        self.assertEqual(len(self.calls), 7)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_authenticated_landing_table_fallback(self):
        self.connect()
        body = self.stage()
        table = '<table><tr><td>Math</td><td>83%</td><td>9/10</td></tr></table>'
        self.replies.extend([(302, '/LandingPage.aspx'), table, '{}', SUMMARY, '{"d":"No Data Found"}'])
        response = self.submit(body)
        self.assertEqual(response.json()['scraped_count'], 1)
        snap = self.client.get('/portal/snapshot', headers=self.headers).json()
        self.assertEqual(snap['snapshots'][0]['payload']['records'][0]['attendance_pct'], 83)

    def test_mismatched_landing_identity_prevents_sync_and_table_fallback(self):
        self.connect()
        landing = ('<div class="user-profile-link"><small class="uid">26BCS00002</small></div>'
                   '<table><tr><td>Math</td><td>83%</td><td>9/10</td></tr></table>')
        for report in ([], ROWS):
            with self.subTest(has_report=bool(report)):
                body = self.stage()
                self.replies.extend([(302, '/LandingPage.aspx'), landing, '{}', SUMMARY, json.dumps(report)])
                result = self.submit(body)
                self.replies.clear()
                self.assertEqual(result.status_code, 502)
                self.assertNotIn('26BCS00002', result.text)
        self.assertFalse(self.client.get('/portal/snapshot', headers=self.headers).json()['snapshots'])

    def test_reject_external_redirects_images_and_actions(self):
        self.connect()
        for replies in [[(302, 'https://example.invalid/next')],
                        [LOGIN, CHALLENGE.replace('/captcha.jpg', 'http://students.cuchd.in/img')],
                        [LOGIN, CHALLENGE.replace('./Login.aspx', '//example.invalid/Login.aspx')]]:
            self.replies.extend(replies)
            result = self.client.get('/portal/captcha', headers=self.headers)
            self.assertGreaterEqual(result.status_code, 400)
            self.assertNotIn(self.link['password'], result.text)
            self.assertFalse(self.replies)
