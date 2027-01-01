import json
from unittest.mock import patch

from app.db import execute
from tests.support import ApiCase


class StudentRecords(ApiCase):
    def test_private_reads_require_login(self):
        for path in ('/profile', '/pass', '/resumes', '/resume/autofill', '/resume/missing',
                     '/opportunities', '/gigs', '/sprints'):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)

    def test_profile_partial_update_persists_only_for_owner(self):
        initial = self.client.get('/profile', headers=self.headers).json()['profile']
        self.assertEqual(initial, {'name': 'Student', 'email': 'student-1@example.com', 'branch': '',
                                   'year': 0, 'semester': 0, 'cgpa': 0, 'skills': ''})
        fields = {'branch': ' CSE ', 'year': 2, 'semester': 4, 'cgpa': 8.35, 'skills': ' Git, SQL '}
        first = self.client.post('/profile', json=fields, headers=self.headers).json()['profile']
        self.assertEqual(first, {**initial, **fields, 'branch': 'CSE', 'skills': 'Git, SQL'})
        change = {'branch': '  ', 'year': 0, 'cgpa': None}
        updated = self.client.post('/profile', json=change, headers=self.headers).json()['profile']
        self.assertEqual(updated, {**first, 'branch': '', 'year': 0})
        self.assertEqual(self.client.get('/profile', headers=self.headers).json()['profile'], updated)
        other = self.client.get('/profile', headers=self.auth('student-2')).json()['profile']
        self.assertEqual(other['skills'], '')
        self.assertEqual(self.client.get('/profile', headers=self.auth('missing')).status_code, 404)

    def test_pass_generation_verification_and_claim(self):
        empty = {'passes': [], 'total': 0, 'claimed_count': 0, 'generated': False}
        self.assertEqual(self.client.get('/pass', headers=self.headers).json(), empty)
        generated = self.client.post('/pass/generate', headers=self.headers).json()
        self.assertEqual(generated['total'], 7)
        self.assertTrue(generated['generated'])
        self.assertEqual([p['provider'] for p in generated['passes']],
                         ['GitHub', 'JetBrains', 'Figma', 'Notion', 'Microsoft', 'Canva', 'Autodesk'])
        benefit = generated['passes'][0]
        self.assertEqual(benefit['claim_url'], 'https://education.github.com/pack')
        self.assertEqual(benefit['valid_months'], 24)
        self.assertFalse(benefit['verified'])
        self.assertIsNone(benefit['claimed_at'])
        body = {'pass_id': ' ' + benefit['id'] + ' '}
        denied = self.client.post('/pass/claim', json=body, headers=self.auth('student-2'))
        self.assertEqual(denied.status_code, 404)
        claimed = self.client.post('/pass/claim', json=body, headers=self.headers).json()['pass']
        self.assertTrue(claimed['verified'] and claimed['is_claimed'] and claimed['claimed_at'])
        execute("UPDATE passes SET claimed_at='2025-04-01' WHERE id=?", [benefit['id']])
        again = self.client.post('/pass/claim', json=body, headers=self.headers).json()['pass']
        self.assertEqual(again['claimed_at'], '2025-04-01')
        listed = self.client.post('/pass/generate', headers=self.headers).json()
        self.assertEqual((listed['total'], listed['claimed_count']), (7, 1))
        self.assertEqual(listed['passes'][0], {**again, 'verified': False})
        execute("INSERT INTO portal_accounts (id,user_id,sync_status) VALUES ('p',?,'synced')", [self.uid])
        self.assertTrue(all(p['verified'] for p in self.client.get('/pass', headers=self.headers).json()['passes']))
        self.assertEqual(self.client.get('/pass', headers=self.auth('student-2')).json(), empty)

    def test_passes_remain_available_if_portal_lookup_fails(self):
        expected = self.client.post('/pass/generate', headers=self.headers).json()
        self.assertEqual(expected['total'], 7)
        with patch('app.pass_routes.fetch_one', side_effect=RuntimeError('portal unavailable')):
            response = self.client.get('/pass', headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), expected)
        self.assertFalse(any(card['verified'] for card in response.json()['passes']))

    def test_legacy_pass_without_provider_or_url(self):
        execute("INSERT INTO passes (id,user_id,benefit_name,provider,claim_url) "
                "VALUES ('legacy',?,'Retired benefit',NULL,NULL)", [self.uid])
        listed = self.client.get('/pass', headers=self.headers).json()['passes'][0]
        self.assertEqual((listed['provider'], listed['claim_url'], listed['category']), ('', '', 'General'))
        claimed = self.client.post('/pass/claim', json={'pass_id': 'legacy'}, headers=self.headers).json()['pass']
        self.assertEqual((claimed['provider'], claimed['claim_url']), ('', ''))

    def test_resume_with_null_legacy_version(self):
        resume = self.client.post('/resume/generate', headers=self.headers, json={}).json()['resume']
        execute('UPDATE resumes SET version=NULL WHERE id=?', [resume['id']])
        detail = self.client.get('/resume/' + resume['id'], headers=self.headers).json()['resume']
        listed = self.client.get('/resumes', headers=self.headers).json()['resumes'][0]
        self.assertEqual((detail['version'], listed['version']), (0, 0))

    def test_autofill_latest_snapshot_precedence_and_resume_defaults(self):
        execute('UPDATE users SET year=2,semester=9,skills=?,links=? WHERE id=?',
                [' Python, SQL, Git, Java', '[" link ", ""]', self.uid])
        execute("INSERT INTO portal_accounts (id,user_id) VALUES ('cu',?)", [self.uid])
        old = {'branch': 'IT', 'cgpa': 7, 'qualifications': [
            {'exam': '12TH', 'institution': 'cbse'}, {'exam': '10th', 'year': '2023'}, {}]}
        new = {'profile': {'program': ' B.E. Computer Science ', 'branch': ' CSE ', 'cgpa': '8.75',
                           'semester': '4', 'qualifications': [
                               {'exam': '12th', 'institution': 'CBSE', 'year': 2025, 'score': '92%'}]}}
        for key, payload in [('old', json.dumps(old)), ('new', json.dumps(new)), ('bad', '{')]:
            execute("INSERT INTO portal_snapshots (id,portal_account_id,payload) VALUES (?,'cu',?)", [key, payload])
        auto = self.client.get('/resume/autofill', headers=self.headers).json()
        self.assertEqual((auto['branch'], auto['semester'], auto['cgpa']), ('CSE', 4, 8.75))
        self.assertEqual(auto['links'], [' link ', ''])
        self.assertEqual(len(auto['qualifications']), 2)
        self.assertEqual(auto['education_lines'], [
            'B.E. Computer Science · Year 2 · Semester 4 · CGPA 8.75 · Chandigarh University',
            '12th · CBSE · 2025 · 92%', '10th'])
        resume = self.client.post('/resume/generate', headers=self.headers,
                                  json={'projects': [' P1 ', '', 'P2']}).json()['resume']
        content = resume['content']
        self.assertEqual(content['education'], auto['education_lines'])
        self.assertEqual(content['links'], ['link'])
        self.assertEqual(content['summary'], 'CSE student skilled in Python, SQL, Git.')
        self.assertEqual((content['ats_score'], content['ats_tips']), (100, []))
        self.assertNotIn('custom_template', content)
        self.assertEqual(self.client.get('/resume/autofill', headers=self.auth('student-2')).json()['branch'], '')
        execute("UPDATE users SET branch='ME',cgpa=9.2 WHERE id=?", [self.uid])
        auto = self.client.get('/resume/autofill', headers=self.headers).json()
        self.assertEqual((auto['branch'], auto['cgpa']), ('ME', 9.2))

    def test_resume_versions_custom_template_and_ownership(self):
        first = self.client.post('/resume/generate', headers=self.headers, json={'template': 'custom'}).json()['resume']
        self.assertEqual((first['title'], first['version'], first['template']), ('Resume v1', 1, 'classic'))
        self.assertEqual(first['content']['ats_score'], 20)
        self.assertEqual(len(first['content']['ats_tips']), 4)
        self.assertEqual(first['content']['summary'], 'Student — eager to learn and build.')
        body = {'title': '  Job ', 'template': 'unknown', 'skills': 'Git, , SQL, Rust',
                'education': '  School\r\n\nB\nC\nD\nE\nF\nG', 'projects': [' p '] * 12,
                'experience': [' ', ' team '], 'custom_template': {
                    'name': '  ', 'accent_color': 'red;', 'font_family': 'Comic Sans',
                    'header_note': 'a' * 150, 'section_order': [' SKILLS', 'script', 'skills', 'projects']}}
        second = self.client.post('/resume/generate', headers=self.headers, json=body).json()['resume']
        self.assertEqual((second['title'], second['version'], second['template']), ('Job', 2, 'custom'))
        content = second['content']
        self.assertEqual(content['education'], ['School', 'B', 'C', 'D', 'E', 'F'])
        self.assertEqual(content['projects'], ['p'] * 10)
        self.assertEqual(content['experience'], ['team'])
        self.assertEqual(content['custom_template'], {
            'name': 'Custom', 'accent_color': '#1d4ed8', 'font_family': 'sans', 'header_note': 'a' * 120,
            'section_order': ['skills', 'projects', 'summary', 'education', 'experience', 'links']})
        path = '/resume/' + second['id']
        self.assertEqual(self.client.get(path, headers=self.headers).json(), {'resume': second})
        self.assertEqual(self.client.get(path, headers=self.auth('student-2')).status_code, 404)
        self.assertEqual(self.client.get('/resumes', headers=self.auth('student-2')).json()['resumes'], [])
        rows = self.client.get('/resumes', headers=self.headers).json()['resumes']
        self.assertEqual([(r['version'], r['ats_score']) for r in rows], [(2, 100), (1, 20)])
        execute('UPDATE resume_docs SET content=? WHERE resume_id=?', ['{"ats_score":99}', second['id']])
        self.assertEqual(self.client.get('/resumes', headers=self.headers).json()['resumes'][0]['ats_score'], 0)
        bad = self.client.get(path, headers=self.headers)
        self.assertEqual((bad.status_code, bad.json()['error']), (500, 'failed to parse resume content'))
