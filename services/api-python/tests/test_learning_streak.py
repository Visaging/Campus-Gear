from datetime import date, timedelta
from unittest.mock import patch

from app.db import execute
from tests.support import ApiCase


class StreakTests(ApiCase):
    def setUp(self):
        super().setUp()
        self.today = date(2026, 2, 1)
        self.enterContext(patch('app.streak.today', return_value=self.today))

    def status(self):
        return self.client.get('/streak', headers=self.headers).json()

    def post(self, action):
        response = self.client.post('/streak/' + action, headers=self.headers)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_checkin_and_same_day_replay(self):
        initial = self.status()
        self.assertFalse(initial['active'])
        self.assertIsNone(initial['last_activity_date'])
        self.assertEqual(initial['xp_to_next_level'], 200)
        self.assertEqual([p['id'] for p in initial['perks']],
                         ['first_steps', 'dedicated', 'consistent', 'warrior', 'master', 'legend'])
        first = self.post('checkin')
        self.assertFalse(first['streak_broken'])
        self.assertEqual(first['xp_gained'], 10)
        self.assertEqual(first['status']['checkin_dates'], ['2026-02-01'])
        again = self.post('checkin')
        self.assertTrue(again['already_checked_in'])
        self.assertEqual(again['xp_gained'], 0)
        self.assertEqual(again['status'], first['status'])
        self.assertEqual(self.client.get('/streak', headers=self.auth('student-2')).json(), initial)

    def test_history_cap_level_and_broken_streak(self):
        execute("""INSERT INTO streaks (id, user_id, current_streak, best_streak, last_activity_at, xp, level)
                   VALUES ('s', ?, 95, 95, '2026-01-31 07:12:00', 490, 4)""", [self.uid])
        status = self.status()
        self.assertTrue(status['active'])
        self.assertEqual(status['checkin_dates'],
                         [str(self.today - timedelta(days=n)) for n in range(90, 0, -1)])
        checked = self.post('checkin')
        self.assertTrue(checked['boss_fight_due'])
        self.assertTrue(checked['level_up'])
        self.assertEqual(checked['status']['level'], 5)
        self.assertEqual(checked['status']['current_streak'], 96)
        with patch('app.streak.today', return_value=date(2026, 2, 3)):
            self.assertFalse(self.status()['active'])
            reset = self.post('checkin')
            self.assertTrue(reset['streak_broken'])
            self.assertEqual(reset['status']['current_streak'], 1)
            self.assertEqual(reset['status']['best_streak'], 96)
            self.assertEqual(len(reset['status']['checkin_dates']), 92)

    def test_freeze_purchase_and_automatic_consumption(self):
        failed = self.post('freeze')
        self.assertFalse(failed['purchased'])
        self.assertFalse(failed['bought'])
        self.assertEqual(failed['cost_xp'], 100)
        self.post('checkin')
        execute('UPDATE streaks SET xp=125 WHERE user_id=?', [self.uid])
        bought = self.post('freeze')
        self.assertTrue(bought['purchased'])
        self.assertTrue(bought['bought'])
        self.assertEqual((bought['xp'], bought['freeze_tokens']), (25, 1))
        self.assertEqual(self.status(), bought['status'])
        with patch('app.streak.today', return_value=date(2026, 2, 3)):
            check = self.post('checkin')
            self.assertFalse(check['streak_broken'])
            self.assertEqual(check['status']['current_streak'], 2)
            self.assertEqual(check['status']['freeze_tokens'], 0)
            self.assertEqual(self.status()['checkin_dates'], ['2026-02-01', '2026-02-03'])

    def test_perks_only_boost_cross_module_rewards(self):
        self.assertEqual(self.client.post('/streak/perks/invalid', headers=self.headers).status_code, 404)
        self.assertFalse(self.post('perks/dedicated')['claimed'])
        claimed = self.post('perks/first_steps')
        self.assertTrue(claimed['perk']['claimed'])
        self.assertEqual(claimed['xp_gained'], 25)
        self.assertIsNone(self.post('perks/first_steps')['perk'])
        execute('UPDATE streaks SET xp=700, level=7 WHERE user_id=?', [self.uid])
        self.assertEqual(self.post('perks/dedicated')['status']['xp_multiplier'], 1.25)
        quest = self.client.post('/quest/complete', headers=self.headers,
                                 json={'quest_id': 'linux-1', 'answer': 'pwd'}).json()
        self.assertEqual(quest['xp_gained'], 10)
        self.assertEqual(self.status()['xp'], 763)
        self.assertEqual(self.post('perks/consistent')['status']['xp_multiplier'], 1.5)
        self.assertEqual(self.post('checkin')['status']['xp'], 873)
        self.assertEqual(self.status()['level'], 8)


class LearningAuthTests(ApiCase):
    def test_protected_routes_require_user(self):
        for path in ('/gap/report', '/streak', '/quests', '/viva/sessions', '/toast/metrics'):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)
        for path in ('/gap/marks', '/gap/from-portal', '/streak/checkin', '/streak/freeze',
                     '/streak/perks/first_steps', '/quests/generate', '/quest/complete',
                     '/viva/session', '/viva/grade', '/toast/record'):
            with self.subTest(path=path):
                self.assertEqual(self.client.post(path, json={}).status_code, 401)
