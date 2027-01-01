import json
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock, patch

import requests

from app.db import execute, query
from tests.support import ApiCase


class Opportunities(ApiCase):
    def test_seed_filter_save_and_rescore(self):
        response = self.client.get('/opportunities', headers=self.headers).json()
        self.assertEqual(set(response), {'opportunities', 'profile'})
        self.assertEqual(len(response['opportunities']), 24)
        self.assertEqual(response['profile'], {'branch': '', 'year': 0, 'semester': 0, 'cgpa': 0})
        oid = 'opp-flipkart-grid'
        body = {'opportunity_id': ' ' + oid}
        saved = self.client.post('/opportunities/apply', headers=self.headers, json=body).json()
        self.assertEqual(saved, {'saved': True, 'opportunity_id': oid, 'title': 'Flipkart GRiD 7.0'})
        execute("UPDATE opportunities SET title='stale' WHERE id=?", [oid])
        self.client.post('/profile', headers=self.headers, json={'year': 2, 'cgpa': 7, 'semester': 4})
        execute("INSERT INTO portal_accounts (id,user_id) VALUES ('pa',?)", [self.uid])
        execute("INSERT INTO portal_snapshots (id,portal_account_id,payload) VALUES ('s','pa',?)",
                ['{"program":"Computer Science"}'])
        result = self.client.get('/opportunities', params={'type': ' HACKATHON '}, headers=self.headers).json()
        self.assertEqual(result['profile'], {'year': 2, 'semester': 4, 'cgpa': 7, 'branch': 'CSE'})
        self.assertEqual(self.client.get('/profile', headers=self.headers).json()['profile']['branch'], '')
        self.assertTrue(all(o['opportunity_type'] == 'hackathon' for o in result['opportunities']))
        item = next(o for o in result['opportunities'] if o['id'] == oid)
        self.assertTrue(item['saved'])
        self.assertEqual(item['title'], saved['title'])
        self.assertEqual(query('SELECT count(*) FROM opp_matches WHERE user_id=?', [self.uid])[0][0], 24)
        self.assertEqual(query('SELECT match_score FROM opp_matches WHERE opportunity_id=?', [oid])[0][0],
                         item['match_score'])
        other = self.auth('student-2')
        self.client.post('/opportunities/apply', headers=other, json={**body, 'saved': False})
        self.assertFalse(query('SELECT id FROM opp_matches WHERE user_id=?', ['student-2']))
        self.client.post('/opportunities/apply', headers=other, json=body)
        self.client.post('/opportunities/apply', headers=self.headers, json={**body, 'saved': False})
        self.assertEqual([tuple(r) for r in query('SELECT user_id,is_notified FROM opp_matches '
                                               'WHERE opportunity_id=? ORDER BY user_id', [oid])],
                         [(self.uid, 0), ('student-2', 1)])
        missing = self.client.post('/opportunities/apply', headers=self.headers, json={'opportunity_id': 'none'})
        self.assertEqual((missing.status_code, missing.json()['error']), (404, "opportunity 'none' not found"))

    def test_eligibility_and_deadline_order(self):
        today = datetime.now(timezone.utc).date()
        cases = [('late', 40), ('soon', 10), ('past', -1), ('unknown', None), ('today', 0), ('bad', 2)]
        for key, delta in cases:
            deadline = (today + timedelta(days=delta)).isoformat() if delta is not None else 'TBD'
            execute('INSERT INTO opportunities (id,opportunity_type,deadline,eligible_branches,eligible_years,min_cgpa) '
                    'VALUES (?,?,?,?,?,?)', [key, 'fixture', deadline, 'IT, CSE', '2,3', 7.5 if key != 'bad' else 9])
        path = '/opportunities?type=fixture'
        items = self.client.get(path, headers=self.headers).json()['opportunities']
        self.assertEqual(items[0]['match_score'], 75)
        self.client.post('/profile', headers=self.headers, json={'branch': 'B.E. CSE', 'year': 2, 'cgpa': 7.5})
        items = self.client.get(path, headers=self.headers).json()['opportunities']
        self.assertEqual([(o['id'], o['match_score'], o['eligible'], o['days_left']) for o in items], [
            ('today', 100, True, 0), ('soon', 100, True, 10), ('late', 90, True, 40),
            ('past', 85, False, -1), ('bad', 85, False, 2), ('unknown', 85, True, None)])
        self.client.post('/profile', headers=self.headers, json={'branch': 'ME', 'year': 1})
        item = self.client.get(path, headers=self.headers).json()['opportunities'][0]
        self.assertEqual((item['match_score'], item['eligible']), (60, False))

    @patch('app.opportunities.requests.get')
    def test_refresh_ingests_three_feeds_safely_and_retains_results_on_failure(self, get):
        html = '''<div class="individual_internship"><h3><a href="/listing?x=1">Rust <b>Intern</b></a></h3>
                  <div class="company-name">Acme Labs</div><span class="stipend">₹15,000</span></div>'''
        devpost = {'hackathons': [{'title': 'BuildAI', 'url': 'https://buildai.devpost.com/',
                                  'organization_name': 'DevOrg', 'prize_amount': '$500'},
                                 {'title': 'Skip', 'url': 'https://notdevpost.com/'},
                                 {'title': 'Skip', 'url': 'http://devpost.com/'}]}
        unstop = {'data': {'data': [{'title': 'CampusHack', 'public_url': '/hackathons/campus',
                                    'end_date': '2027-06-01T23:59:00Z', 'organisation': {'name': 'CU'}}]}}
        feeds = [Mock(status_code=200, text=text) for text in (html * 2, json.dumps(devpost), json.dumps(unstop))]
        get.side_effect = feeds + feeds + [requests.Timeout(), Mock(status_code=302), Mock(status_code=200, text='{')]
        path = '/opportunities?refresh=true'
        result = self.client.get(path, headers=self.headers).json()
        self.assertEqual(result['live_sources_ok'], ['internshala', 'devpost', 'unstop'])
        self.assertEqual(result['live_refreshed'], 3)
        live = {o['title']: o for o in result['opportunities'] if o['id'].startswith('live-')}
        self.assertEqual(live['Rust Intern']['source_url'], 'https://internshala.com/listing')
        self.assertIn('Stipend: ₹15,000', live['Rust Intern']['description'])
        self.assertEqual(live['BuildAI']['description'], 'Hosted by DevOrg on Devpost · Prizes: $500')
        self.assertEqual(live['CampusHack']['deadline'], '2027-06-01')
        self.assertRegex(live['CampusHack']['id'], r'^live-unstop-[a-f0-9]{16}$')
        self.assertEqual(len(self.client.get(path, headers=self.headers).json()['opportunities']), 27)
        failed = self.client.get(path, headers=self.headers).json()
        self.assertEqual((failed['live_refreshed'], failed['live_sources_ok'], len(failed['opportunities'])), (0, [], 27))
        self.assertEqual(get.call_count, 9)
        for call in get.call_args_list:
            self.assertFalse(call.kwargs['allow_redirects'])
            self.assertEqual(call.kwargs['timeout'], 8)
