import json

from app.db import execute, fetch_one
from tests.support import ApiCase


class ShareCase(ApiCase):
    def link(self, kind, ref=None, **options):
        response = self.client.post('/share', headers=self.headers, json={
            'share_type': kind, 'owner_id': self.uid, 'ref_id': ref or self.uid, **options,
        })
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        slug = result['slug']
        self.assertRegex(slug, '^[0-9a-f]{8}$')
        self.assertEqual(result, {'slug': slug, 'url': '/s/' + slug})
        return '/share/' + slug

    def artifact(self, kind, ref=None):
        response = self.client.get(self.link(kind, ref))
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn('payload', response.json(), response.text)
        return response.json()['payload']


class ShareLinks(ShareCase):
    def test_public_read_tracks_pre_increment_views_and_trims_optional_fields(self):
        path = self.link('mock_paper', 'no-paper', payload={'ignored': True})
        slug = path.split('/')[-1]
        row = fetch_one('SELECT id, expires_at FROM share_links WHERE slug=?', [slug])
        self.assertEqual(row['id'][:8], slug)
        self.assertIsNone(row['expires_at'])
        self.assertEqual(self.client.get(path).json(), {
            'slug': slug, 'share_type': 'mock_paper', 'ref_id': 'no-paper',
            'owner_id': self.uid, 'owner_name': 'Student', 'views': 0,
        })
        execute("UPDATE users SET name='  Ada  ' WHERE id=?", [self.uid])
        execute("UPDATE share_links SET title='  Finals  ' WHERE slug=?", [slug])
        second = self.client.get(path).json()
        self.assertEqual((second['views'], second['title'], second['owner_name']), (1, 'Finals', 'Ada'))
        self.assertEqual(fetch_one('SELECT views FROM share_links WHERE slug=?', [slug])['views'], 2)
        self.assertEqual(self.client.get('/share/unknown').status_code, 404)

    def test_anonymous_placeholder_never_publishes_private_data(self):
        body = {'share_type': 'mock_paper', 'ref_id': 'deploy-smoke', 'owner_id': self.uid}
        response = self.client.post('/share', json=body | {
            'metadata': {'publisher_id': self.uid}, 'payload': {'title': 'Not a real paper'},
        })
        self.assertEqual(response.status_code, 200, response.text)
        slug = response.json()['slug']
        execute("INSERT INTO courses(id,user_id,name) VALUES('deploy-smoke',?,'Private')", [self.uid])
        execute("INSERT INTO pyq_papers(id,course_id) VALUES('paper','deploy-smoke')")
        self.assertEqual(self.client.get('/share/' + slug).json(), body | {'slug': slug, 'views': 0})
        for ref in ('paper', 'deploy-smoke'):
            with self.subTest(ref=ref):
                request = body | {'ref_id': ref}
                self.assertEqual(self.client.post('/share', json=request).status_code, 401)
                other = self.client.post('/share', headers=self.auth('student-2'),
                                         json=request | {'owner_id': 'student-2'})
                self.assertEqual(other.status_code, 404)

    def test_anonymous_catalogs_have_no_personalization(self):
        execute("INSERT INTO campus_maps(id,user_id,name) VALUES('m',?,'My private map')", [self.uid])
        execute("INSERT INTO cal_events(id,title) VALUES('club','Dance')")
        for kind in ('campus_map', 'cal_card'):
            with self.subTest(kind=kind):
                body = {'share_type': kind, 'owner_id': self.uid, 'ref_id': self.uid}
                link = self.client.post('/share', json=body)
                self.assertEqual(link.status_code, 200, link.text)
                result = self.client.get('/share/' + link.json()['slug']).json()
                self.assertNotIn('owner_name', result)
                if kind == 'campus_map':
                    self.assertIsNone(result['payload']['map_name'])
                else:
                    self.assertEqual(result['payload']['events'][0]['title'], 'Dance')

    def test_unverified_legacy_link_cannot_publish_profile(self):
        execute("""INSERT INTO share_links(id,slug,share_type,ref_id,owner_id)
                   VALUES('old','12345678','portfolio',?,?)""", [self.uid, self.uid])
        for metadata in ('{}', 'broken', 'null'):
            with self.subTest(metadata=metadata):
                execute('UPDATE share_links SET metadata=?', [metadata])
                link = self.client.get('/share/12345678')
                self.assertEqual(link.status_code, 200, link.text)
                self.assertNotIn('owner_name', link.json())
                self.assertNotIn('payload', link.json())

    def test_expired_links_do_not_count_or_resolve(self):
        path = self.link('portfolio', expires_in_minutes=30)
        lifetime = fetch_one("SELECT (julianday(expires_at)-julianday('now'))*1440 AS minutes FROM share_links")
        self.assertAlmostEqual(lifetime['minutes'], 30, delta=0.2)
        self.assertIn('payload', self.client.get(path).json())
        for expired in ('2001-01-01T00:00:00Z', '2001-01-01 00:00:00', 'not a date'):
            with self.subTest(expired=expired):
                execute('UPDATE share_links SET expires_at=?', [expired])
                response = self.client.get(path)
                self.assertEqual(response.status_code, 404)
                self.assertNotIn('payload', response.json())
                self.assertEqual(fetch_one('SELECT views FROM share_links')['views'], 1)

    def test_invalid_requests_are_not_persisted(self):
        body = {'share_type': 'streak_card', 'ref_id': self.uid, 'owner_id': self.uid}
        for change in ({'share_type': 'unknown'}, {'owner_id': 'missing'}, {'owner_id': ''},
                       {'ref_id': 'x' * 201}, {'ref_id': ''}, {'expires_in_minutes': -1},
                       {'expires_in_minutes': 10**20}):
            with self.subTest(change=change):
                response = self.client.post('/share', headers=self.headers, json=body | change)
                self.assertEqual(response.status_code, 400, response.text)
                self.assertIn('error', response.json())
                if change.get('share_type') == 'unknown':
                    self.assertIn('mock_paper, gap_report', response.json()['error'])
        self.assertIsNone(fetch_one('SELECT id FROM share_links'))

    def test_only_owner_can_publish_private_data(self):
        execute("INSERT INTO resumes(id,user_id) VALUES('cv',?)", [self.uid])
        execute("INSERT INTO resume_docs(resume_id,content) VALUES('cv',?)", [json.dumps({'name': 'Private'})])
        for kind, ref in [('resume', 'cv'), ('portal_card', self.uid), ('streak_card', self.uid)]:
            body = {'share_type': kind, 'ref_id': ref, 'owner_id': self.uid}
            with self.subTest(kind=kind):
                self.assertEqual(self.client.post('/share', json=body).status_code, 401)
                other = self.client.post('/share', json=body, headers=self.auth('student-2'))
                self.assertEqual(other.status_code, 403)
        foreign_ref = self.client.post('/share', headers=self.auth('student-2'), json={
            'share_type': 'resume', 'ref_id': 'cv', 'owner_id': 'student-2',
        })
        self.assertEqual(foreign_ref.status_code, 404)
        self.assertIsNone(fetch_one('SELECT id FROM share_links'))
        # A saved link is not proof that the underlying record still belongs to its creator.
        path = self.link('resume', 'cv')
        execute("UPDATE resumes SET user_id='student-2' WHERE id='cv'")
        self.assertNotIn('payload', self.client.get(path).json())

    def test_transferred_reference_does_not_publish_a_different_gig(self):
        execute("INSERT INTO gig_profiles(id,user_id) VALUES('shared',?),('other',?)", [self.uid, self.uid])
        path = self.link('gig_card', 'shared')
        self.assertEqual(self.client.get(path).json()['payload']['profile_id'], 'shared')
        execute("UPDATE gig_profiles SET user_id='student-2' WHERE id='shared'")
        self.assertNotIn('payload', self.client.get(path).json())

    def test_foreign_records_do_not_create_links_even_for_types_with_fallbacks(self):
        execute("INSERT INTO courses(id,user_id) VALUES('c','student-2')")
        execute("INSERT INTO gap_snapshots(id,user_id,course_id,report_json) VALUES('x','student-2','c','{}')")
        execute("INSERT INTO gig_profiles(id,user_id) VALUES('x','student-2')")
        execute("INSERT INTO resumes(id,user_id) VALUES('x','student-2')")
        execute("INSERT INTO viva_sessions(id,user_id) VALUES('x','student-2')")
        execute("INSERT INTO speaking_sessions(id,user_id) VALUES('x','student-2')")
        execute("INSERT INTO sprints(id,user_id) VALUES('x','student-2')")
        for kind in ('gap_report', 'gig_card', 'portfolio', 'viva_card', 'toast_card', 'sprint_card'):
            with self.subTest(kind=kind):
                body = {'share_type': kind, 'owner_id': self.uid, 'ref_id': 'x'}
                self.assertEqual(self.client.post('/share', headers=self.headers, json=body).status_code, 404)
        self.assertIsNone(fetch_one('SELECT id FROM share_links'))


class Artifacts(ShareCase):
    def test_owned_paper_by_id_or_latest_for_course_and_gap_snapshot(self):
        execute("INSERT INTO courses(id,user_id,name,code) VALUES('c',?,'Algorithms','CS')", [self.uid])
        execute("INSERT INTO pyq_papers(id,course_id,year) VALUES('new','c',2026),('old','c',2024)")
        execute("""INSERT INTO questions(id,pyq_paper_id,question_text,marks)
                   VALUES('a','new','First',2),('b','new','Second',10)""")
        self.assertEqual(self.artifact('mock_paper', 'old')['paper_id'], 'old')
        paper = self.artifact('mock_paper', 'c')
        self.assertEqual((paper['paper_id'], paper['course_code']), ('new', 'CS'))
        self.assertEqual([q['marks'] for q in paper['questions']], [10, 2])
        execute("""INSERT INTO gap_snapshots(id,user_id,course_id,course_name,report_json)
                   VALUES('report',?,'c','Algorithms',?)""", [self.uid, '{"weak_topics":["Graphs"]}'])
        report = self.artifact('gap_report', 'previous')
        self.assertEqual(report['weak_topics'], ['Graphs'])
        self.assertEqual(report['report_id'], 'report')
        self.assertEqual(report['course_name'], 'Algorithms')
        self.assertIn('created_at', report)
        execute("UPDATE gap_snapshots SET report_json='broken'")
        self.assertNotIn('payload', self.client.get(self.link('gap_report', 'report')).json())

    def test_only_owned_topic_names_are_resolved(self):
        execute("INSERT INTO courses(id,user_id) VALUES('own',?),('other','student-2')", [self.uid])
        execute("INSERT INTO syllabi(id,course_id) VALUES('s','other')")
        execute("INSERT INTO topics(id,syllabus_id,name) VALUES('t','s','Topic')")
        execute("INSERT INTO pyq_papers(id,course_id) VALUES('p','own')")
        execute("INSERT INTO questions(id,pyq_paper_id,topic_id) VALUES('q','p','t')")
        execute("INSERT INTO viva_sessions(id,user_id,topic_id) VALUES('v',?,'t')", [self.uid])
        for course, paper_topic, viva_topic in [('other', '', 'Viva session'), ('own', 'Topic', 'Topic')]:
            with self.subTest(course=course):
                execute('UPDATE syllabi SET course_id=?', [course])
                paper = self.artifact('mock_paper', 'p')
                self.assertEqual(paper['questions'][0]['topic_name'], paper_topic)
                self.assertEqual(self.artifact('viva_card', 'v')['topic_name'], viva_topic)

    def test_resume_and_portfolio_have_distinct_projections(self):
        doc = {'name': 'Jo', 'skills': ['SQL'], 'ats_score': 92, 'email': 'jo@example.org'}
        execute("INSERT INTO resumes(id,user_id,title) VALUES('cv',?,'CV')", [self.uid])
        execute("INSERT INTO resume_docs(resume_id,content) VALUES('cv',?)", [json.dumps(doc)])
        self.assertEqual(self.artifact('resume', 'cv')['content'], doc)
        self.assertEqual(self.artifact('portfolio', 'cv'), {
            'source': 'resume', 'name': 'Jo', 'skills': ['SQL'], 'year': 0,
            'branch': '', 'links': [], 'projects': [], 'ats_score': 92,
        })
        execute("UPDATE users SET links=?, skills=' Rust, , Go ' WHERE id=?", ['[" site ", ""]', self.uid])
        profile = self.artifact('portfolio')
        self.assertEqual(profile['source'], 'profile')
        self.assertEqual(profile['skills'], ['Rust', 'Go'])
        self.assertEqual(profile['links'], ['site'])
        self.assertNotIn('email', profile)
        execute("UPDATE resume_docs SET content='not JSON'")
        self.assertNotIn('payload', self.client.get(self.link('resume', 'cv')).json())

    def test_opportunity_matches_and_public_fallback(self):
        execute("INSERT INTO opportunities(id,title) VALUES('a','Internship'),('b','Challenge')")
        execute("""INSERT INTO opp_matches(id,user_id,opportunity_id,match_score)
                   VALUES('1','student-2','a',100)""")
        self.assertEqual([o['match_score'] for o in self.artifact('opp_list')['opportunities']], [0, 0])
        execute("INSERT INTO opp_matches(id,user_id,opportunity_id,match_score) VALUES('2',?,'b',90)", [self.uid])
        matches = self.artifact('opp_list')['opportunities']
        self.assertEqual([(o['title'], o['match_score']) for o in matches], [('Challenge', 90)])

    def test_map_and_calendar_share_only_public_catalog_fields(self):
        execute("INSERT INTO campus_maps(id,user_id,name,layers) VALUES('m',?,' Home ','private')", [self.uid])
        catalog = self.client.get('/campus/buildings').json()
        self.assertEqual(self.artifact('campus_map'), catalog | {'map_name': 'Home'})
        self.assertNotIn('map_name', self.client.get('/campus/buildings').json())
        execute("INSERT INTO cal_events(id,title,is_public) VALUES('1','Club',1),('2','Hidden',0)")
        events = self.artifact('cal_card')['events']
        self.assertEqual([event['title'] for event in events], ['Club'])
        self.assertEqual(set(events[0]), {'title', 'club_name', 'description', 'starts_at', 'ends_at', 'location'})

    def test_challenge_rank_and_streak(self):
        execute("INSERT INTO guessr_photos(id) VALUES('photo')")
        execute("""INSERT INTO guessr_rounds(id,user_id,photo_id,score,distance_meters)
                   VALUES('r1',?,'photo',400,600),('r2',?,'photo',200,800),('r3','student-2','photo',800,100)""",
                [self.uid, self.uid])
        self.assertEqual(self.artifact('guessr_challenge'), {
            'total_score': 600, 'rounds': 2, 'best_score': 400, 'best_distance_meters': 600, 'rank': 2,
        })
        execute("""INSERT INTO streaks(id,user_id,xp,current_streak,last_activity_at)
                   VALUES('s',?,87,5,'2026-02-10 17:00:00')""", [self.uid])
        self.assertEqual(self.artifact('streak_card'), {
            'current_streak': 5, 'best_streak': 0, 'level': 1, 'xp': 87, 'last_activity_date': '2026-02-10',
        })

    def test_sprint_and_gig(self):
        execute("INSERT INTO sprints(id,user_id,challenge_name) VALUES('s',?,'Ship')", [self.uid])
        execute("INSERT INTO sprint_logs(id,sprint_id,day,proof_hash) VALUES('2','s',2,'secret'),('1','s',1,'')")
        sprint = self.artifact('sprint_card', 's')
        self.assertIs(sprint['is_completed'], False)
        self.assertIsNone(sprint['completed_at'])
        self.assertEqual([log['day'] for log in sprint['logs']], [1, 2])
        self.assertNotIn('proof_hash', sprint['logs'][1])
        execute("""INSERT INTO gig_profiles(id,user_id,skill,packages,pricing)
                   VALUES('g',?,'Design',?,'42')""", [self.uid, '["logo"]'])
        gig = self.artifact('gig_card', 'previous')
        self.assertEqual((gig['profile_id'], gig['packages'], gig['pricing']), ('g', ['logo'], '42'))
        execute("UPDATE gig_profiles SET packages='[4]'")
        self.assertEqual(self.artifact('gig_card', 'g')['packages'], [])

    def test_viva_and_toast_do_not_expose_recordings_or_transcripts(self):
        execute("""INSERT INTO viva_sessions(id,user_id,score,feedback,transcript)
                   VALUES('v',?,85,?,'secret')""", [self.uid, '{"topic_name":"Lists","results":[1]}'])
        viva = self.artifact('viva_card', 'v')
        self.assertEqual((viva['topic_name'], viva['letter_grade'], viva['results']), ('Lists', 'A', [1]))
        self.assertIs(viva['graded'], True)
        self.assertNotIn('transcript', viva)
        execute("INSERT INTO speaking_sessions(id,user_id,audio_path) VALUES('t',?,'private')", [self.uid])
        toast = self.artifact('toast_card', 't')
        self.assertEqual((toast['toast_score'], toast['filler_breakdown']), (0, {}))
        self.assertNotIn('audio_path', toast)
        execute('INSERT INTO toast_metrics(session_id,user_id,filler_breakdown) VALUES(?,?,?)',
                ['t', self.uid, '{"um":2}'])
        self.assertEqual(self.artifact('toast_card', 't')['filler_breakdown'], {'um': 2})
        execute("UPDATE toast_metrics SET user_id='student-2'")
        self.assertEqual(self.artifact('toast_card', 't')['filler_breakdown'], {})
        execute("UPDATE toast_metrics SET user_id=?, filler_breakdown='broken'", [self.uid])
        self.assertEqual(self.artifact('toast_card', 't')['filler_breakdown'], {})

    def test_quest_and_pass_catalogs(self):
        execute("INSERT INTO quest_tracks(id,user_id,track_name,xp) VALUES('track',?,'git',20)", [self.uid])
        execute("""INSERT INTO quest_completions(id,user_id,quest_id,track,xp)
                   VALUES('q',?,'git-1','git',10)""", [self.uid])
        quest = self.artifact('quest_card')
        self.assertEqual(quest['total_xp'], 10)
        self.assertEqual(quest['tracks'][0]['xp_to_next_level'], 10)
        self.assertEqual(quest['completed'][0]['title'], 'Status check')
        self.assertEqual(quest['completed'][0]['track_title'], 'Git & GitHub')
        execute("""INSERT INTO passes(id,user_id,benefit_name,is_claimed)
                   VALUES('p',?,'Figma Education Plan',1),('p2',?,'Other',0)""", [self.uid, self.uid])
        passes = self.artifact('pass_card')
        self.assertEqual((passes['total'], passes['claimed_count']), (2, 1))
        self.assertIs(passes['passes'][0]['is_claimed'], True)
        self.assertIn('Figma Professional', passes['passes'][0]['description'])
        self.assertEqual(passes['passes'][1]['description'], '')

    def test_portal_card_is_summary_only(self):
        execute("""INSERT INTO portal_accounts(id,user_id,portal_name,portal_user_id,encrypted_creds,last_sync_at)
                   VALUES('account',?,'CUIMS','private-id','private-creds',NULL)""", [self.uid])
        execute("INSERT INTO portal_snapshots(id,portal_account_id,payload) VALUES('s','account','secret')")
        self.assertEqual(self.artifact('portal_card'), {
            'portal_name': 'CUIMS', 'sync_status': 'idle', 'last_sync_at': None, 'snapshots': 1,
        })
