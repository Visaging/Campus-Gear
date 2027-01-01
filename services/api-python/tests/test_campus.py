from app.db import execute, fetch_one
from tests.support import ApiCase


class Campus(ApiCase):
    def test_public_catalog(self):
        catalog = self.client.get('/campus/buildings').json()
        self.assertEqual(catalog['campus'], 'Chandigarh University')
        self.assertEqual(catalog['center'], {'lat': 30.7687, 'lng': 76.5765})
        buildings = catalog['buildings']
        self.assertEqual([row['id'] for row in buildings], [
            'b-gate-1', 'b-a1', 'b-a2', 'b-a3', 'b-b1', 'b-b2', 'b-b3', 'b-c1',
            'b-d6-library', 'b-hr-cafe', 'b-fountain-park', 'b-sports', 'b-sbi', 'b-hostels-nc',
        ])
        self.assertEqual(buildings[8]['name'], 'Block D6 (Star Library)')
        self.assertTrue(all(len(b['tips']) == 2 and b['description'] for b in buildings))

    def test_authentication_required(self):
        for path in ('/uploads', '/uploads/missing', '/guessr/leaderboard'):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)
        for path in ('/uploads', '/cal/events', '/guessr/round'):
            with self.subTest(path=path):
                self.assertEqual(self.client.post(path, json={}).status_code, 401)


class Guessr(ApiCase):
    def play(self, **body):
        response = self.client.post('/guessr/round', headers=self.headers, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def board(self):
        return self.client.get('/guessr/leaderboard', headers=self.headers).json()

    def test_deal_without_repeats_then_reuse(self):
        seen = set()
        for _ in range(8):
            deal = self.play(guess_lat=30)
            self.assertIsNone(deal['result'])
            photo = deal['photo']
            self.assertEqual(set(photo), {'id', 'emoji', 'hint'})
            self.assertNotIn(photo['id'], seen)
            seen.add(photo['id'])
            self.play(photo_id=photo['id'], guess_lat=0, guess_lng=0)
        self.assertEqual(fetch_one('SELECT count(*) AS n FROM guessr_photos')['n'], 8)
        self.assertIn(self.play()['photo']['id'], seen)
        self.assertEqual(self.board()['me']['rounds'], 8)

    def test_score_distance_and_xp_with_perks(self):
        execute("""INSERT INTO streaks(id,user_id,xp,level,claimed_perks)
                   VALUES('s',?,195,1,'dedicated,consistent')""", [self.uid])
        bullseye = self.play(photo_id='gp-library', guess_lat=30.7715193, guess_lng=76.5694573)
        self.assertIsNone(bullseye['photo'])
        result = bullseye['result']
        self.assertEqual(result['guess'], result['correct'])
        self.assertEqual(result['emoji'], '📚')
        self.assertEqual(result['distance_meters'], 0)
        self.assertEqual(result['score'], 1000)
        self.assertEqual(fetch_one('SELECT xp,level FROM streaks WHERE user_id=?', [self.uid]),
                         {'xp': 203, 'level': 2})
        nearby = self.play(photo_id='gp-library', guess_lat=30.7697852, guess_lng=76.5758372)['result']
        self.assertAlmostEqual(nearby['distance_meters'], 640, delta=5)
        self.assertEqual(nearby['score'], 400)
        self.assertEqual(nearby['message'], 'Warm... but not quite.')
        saved = fetch_one('SELECT distance_meters FROM guessr_rounds WHERE score=400')
        self.assertEqual(saved['distance_meters'], nearby['distance_meters'])
        self.assertEqual(saved['distance_meters'], round(saved['distance_meters'], 1))
        self.assertEqual(self.board()['me'], {'total_score': 1400, 'best_score': 1000, 'rounds': 2, 'rank': 1})

    def test_invalid_guesses_do_not_score(self):
        guess = {'guess_lat': 0, 'guess_lng': 0}
        for change, status in [({}, 400), ({'photo_id': 'missing'}, 404), ({'photo_id': 'x' * 129}, 400),
                               ({'guess_lat': 91}, 400), ({'guess_lng': -181}, 400)]:
            with self.subTest(change=change):
                response = self.client.post('/guessr/round', headers=self.headers, json=guess | change)
                self.assertEqual(response.status_code, status, response.text)
        self.assertEqual(self.board(), {'leaderboard': [], 'me': {
            'total_score': 0, 'best_score': 0, 'rounds': 0, 'rank': None,
        }})

    def test_tied_rank_fewer_rounds_first_and_rank_beyond_top_ten(self):
        execute("INSERT INTO guessr_photos(id) VALUES('photo')")
        execute("""INSERT INTO guessr_rounds(id,user_id,photo_id,score)
                   VALUES('1',?,'photo',400),('2',?,'photo',400),('3','student-2','photo',800)""",
                [self.uid, self.uid])
        board = self.board()
        self.assertEqual([r['user_id'] for r in board['leaderboard']], ['student-2', self.uid])
        self.assertEqual(board['me']['rank'], 1)
        for i in range(10):
            uid = f'other-{i}'
            execute("INSERT INTO users(id,email,password_hash) VALUES(?,?,'unused')", [uid, uid + '@example.org'])
            execute("INSERT INTO guessr_rounds(id,user_id,photo_id,score) VALUES(?,?,'photo',1000)", [uid, uid])
        board = self.board()
        self.assertEqual(len(board['leaderboard']), 10)
        self.assertEqual(board['leaderboard'][0]['name'], 'Student')
        self.assertEqual(board['me']['rank'], 11)


class Calendar(ApiCase):
    def create(self, start, **values):
        body = {'title': ' Meeting ', 'club_name': ' Music ', 'starts_at': start, **values}
        response = self.client.post('/cal/events', json=body, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()['event']

    def test_defaults_public_list_and_validation(self):
        later = self.create(' 2026-04-01 ', ends_at=' ', location=' Room A ')
        self.assertEqual(later, {'id': later['id'], 'club_name': 'Music', 'title': 'Meeting',
                                 'location': 'Room A', 'description': '', 'is_public': True,
                                 'starts_at': '2026-04-01', 'ends_at': '2026-04-01'})
        early = self.create('2026-03-01')
        private = self.create('2026-02-01', is_public=False)
        self.assertIs(private['is_public'], False)
        self.assertEqual(self.client.get('/cal/events').json(), {'events': [early, later]})
        self.assertEqual(fetch_one('SELECT count(*) AS n FROM cal_events')['n'], 3)
        for field, value in [('club_name', ' '), ('title', ' '), ('starts_at', ' '),
                             ('description', 'x' * 2001), ('ends_at', 'x' * 65)]:
            body = {'club_name': 'Music', 'title': 'Practice', 'starts_at': '2026-03-01', field: value}
            with self.subTest(field=field):
                response = self.client.post('/cal/events', json=body, headers=self.headers)
                self.assertEqual(response.status_code, 400, response.text)

    def test_nullable_legacy_event_text(self):
        execute("""INSERT INTO cal_events(id,title,starts_at,description,location)
                   VALUES('old','Meet','2026-03-15',NULL,NULL)""")
        event = self.client.get('/cal/events').json()['events'][0]
        self.assertEqual((event['description'], event['location']), ('', ''))
        self.assertIn('LOCATION:\r\nDESCRIPTION:\r\n', self.client.get('/cal/export.ics').text)

    def test_ics_formats_escapes_and_skips_invalid_or_hidden_events(self):
        event = self.create('2026-03-15', title='Meet, play;', location='A\\B', description='a\r\nb')
        self.create('2026-03-15 17:00', ends_at='2026-03-15T17:10:00Z')
        self.create('2026-03-15T17:00:00+05:30', ends_at='2026-03-15T13:00:00Z')
        self.create('not a date', title='Bad start')
        self.create('2026-03-14', title='Hidden', is_public=False)
        response = self.client.get('/cal/export.ics')
        self.assertEqual(response.headers['content-type'], 'text/calendar; charset=utf-8')
        self.assertEqual(response.headers['content-disposition'], 'attachment; filename="campuscal.ics"')
        text = response.text
        self.assertTrue(text.startswith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'))
        self.assertTrue(text.endswith('END:VCALENDAR\r\n'))
        self.assertNotIn('\n', text.replace('\r\n', ''))
        self.assertEqual(text.count('BEGIN:VEVENT'), 3)
        self.assertIn('UID:' + event['id'] + '@campusos.local', text)
        self.assertRegex(text, r'DTSTAMP:\d{8}T\d{6}Z')
        self.assertIn('DTSTART;VALUE=DATE:20260315\r\nDTEND;VALUE=DATE:20260316', text)
        self.assertIn('DTSTART:20260315T170000\r\nDTEND:20260315T180000', text)
        self.assertIn('DTSTART:20260315T113000Z\r\nDTEND:20260315T130000Z', text)
        self.assertIn(r'SUMMARY:Meet\, play\; (Music)', text)
        self.assertIn(r'LOCATION:A\\B', text)
        self.assertIn(r'DESCRIPTION:a\nb', text)
        self.assertNotIn('Hidden', text)
        self.assertNotIn('Bad start', text)


class Uploads(ApiCase):
    body = {'upload_type': 'pyq_paper', 'course_name': ' Maths ', 'file_url': 'https://example.org/paper.pdf'}

    def queue(self, **values):
        response = self.client.post('/uploads', headers=self.headers, json=self.body | values)
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result, {'id': result['id'], 'status': 'pending'})
        return result['id']

    def test_worker_results_order_status_and_ownership(self):
        first = self.queue(owner_id='student-2')
        second = self.queue(upload_type='syllabus', year=2026, title='Outline', file_name='s.pdf')
        queue = self.client.get('/uploads', headers=self.headers).json()['uploads']
        self.assertEqual([item['id'] for item in queue], [second, first])
        self.assertEqual(queue[1], self.body | {
            'id': first, 'course_name': 'Maths', 'status': 'pending', 'year': 0, 'title': '', 'file_name': '',
            'processed_at': None, 'ocr_text': '', 'error': '', 'created_at': queue[1]['created_at'],
        })
        execute("UPDATE file_uploads SET status='processed',ocr_text='answers',processed_at='2026-05-01' WHERE id=?",
                [first])
        execute("UPDATE file_uploads SET status='failed',error='unreadable' WHERE id=?", [second])
        detail = self.client.get('/uploads/' + first, headers=self.headers).json()
        self.assertEqual(detail['ocr_text'], 'answers')
        self.assertEqual(detail['processed_at'], '2026-05-01')
        self.assertEqual(self.client.get('/uploads?status=processed', headers=self.headers).json(),
                         {'uploads': [detail]})
        failed = self.client.get('/uploads?status=failed', headers=self.headers).json()['uploads']
        self.assertEqual([item['error'] for item in failed], ['unreadable'])
        other = self.auth('student-2')
        self.assertEqual(self.client.get('/uploads', headers=other).json(), {'uploads': []})
        self.assertEqual(self.client.get('/uploads/' + first, headers=other).status_code, 404)
        self.assertEqual(self.client.get('/uploads/missing', headers=self.headers).status_code, 404)

    def test_queue_preserves_object_storage_url(self):
        url = 's3://papers/January%20exam.pdf'
        upload_id = self.queue(file_url=url)
        self.assertEqual(self.client.get('/uploads/' + upload_id, headers=self.headers).json()['file_url'], url)

    def test_validation_does_not_queue_invalid_uploads(self):
        for change in ({'upload_type': 'notes'}, {'course_name': 'x' * 121}, {'file_url': 'invalid'},
                       {'title': 'x' * 201}, {'year': -1}, {'year': 2101}, {'file_name': 'x' * 256}):
            with self.subTest(change=change):
                response = self.client.post('/uploads', json=self.body | change, headers=self.headers)
                self.assertEqual(response.status_code, 400, response.text)
                self.assertIn('error', response.json())
        self.assertEqual(self.client.get('/uploads?status=bad', headers=self.headers).status_code, 400)
        self.assertIsNone(fetch_one('SELECT id FROM file_uploads'))
