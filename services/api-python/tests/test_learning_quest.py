from unittest.mock import patch

from app.db import query
from tests.support import ApiCase


class QuestTests(ApiCase):
    def catalog(self, headers=None):
        return self.client.get('/quests', headers=headers or self.headers).json()

    def complete(self, quest_id, answer, headers=None):
        return self.client.post('/quest/complete', headers=headers or self.headers,
                                json={'quest_id': quest_id, 'answer': answer})

    def generate(self, **body):
        return self.client.post('/quests/generate', headers=self.headers, json=body)

    def test_full_catalog_order_and_recommendations(self):
        catalog = self.catalog()
        self.assertEqual((catalog['quests_total'], catalog['total_xp'], catalog['completed_total']), (64, 0, 0))
        names = 'git linux bash python sql javascript typescript web react docker http regex dsa networking vim security'
        self.assertEqual([t['track_name'] for t in catalog['tracks']], names.split())
        for track in catalog['tracks']:
            self.assertEqual(track['mastery'], 'Unstarted')
            self.assertEqual(track['xp_to_next_level'], 30)
            self.assertEqual(track['next_difficulty'], 'Beginner')
            quests = track['quests']
            self.assertEqual([q['id'] for q in quests], [f"{track['track_name']}-{i}" for i in range(1, 5)])
            self.assertEqual([q['recommended'] for q in quests], [True, False, False, False])
            self.assertEqual([q['xp_reward'] for q in quests], [10, 10, 20, 25])
            self.assertTrue(all(q['prompt'] and q['hint'] and 'answers' not in q for q in quests))

    def test_normalization_progress_xp_and_duplicate(self):
        wrong = self.complete('git-1', 'unknown').json()
        self.assertFalse(wrong['correct'])
        self.assertEqual(wrong['message'], 'Not quite — try again.')
        self.assertIn('state', wrong['hint'])
        with patch('app.quest.generate_json') as ai:
            first = self.complete('git-1', '  ` GIT   status `;!').json()
            self.assertEqual(first['xp_gained'], 10)
            self.assertEqual(first['track']['mastery'], 'Warming up')
            again = self.complete('git-1', 'anything').json()
            self.assertTrue(again['already_completed'])
            self.assertEqual(again['xp_gained'], 0)
            level = self.complete('git-3', 'git fetch').json()
            self.assertEqual(level['xp_gained'], 20)
            self.assertTrue(level['level_up'])
            self.assertEqual(level['track']['mastery'], 'Proficient')
            self.assertEqual(level['track']['current_level'], 2)
            self.assertEqual(level['track']['quests'][0]['id'], 'git-2')
            self.complete('git-2', 'git log')
            final = self.complete('git-4', 'git switch --create feature').json()
            ai.assert_not_called()
        self.assertEqual(final['track']['mastery'], 'Mastered')
        self.assertEqual(self.catalog()['tracks'][-1]['track_name'], 'git')
        self.assertEqual(self.catalog()['total_xp'], 65)
        self.assertEqual(self.client.get('/streak', headers=self.headers).json()['xp'], 65)
        self.assertEqual([tuple(r) for r in query('SELECT xp,current_level FROM quest_tracks')], [(65, 3)])
        self.assertEqual(self.catalog(self.auth('student-2'))['completed_total'], 0)

    def test_generated_quests_and_answers_belong_to_owner(self):
        item = {'title': 'Files', 'description': 'Show files.', 'prompt': 'How do you list files?',
                'hint': 'Two letters', 'xp_reward': 17, 'answers': ['ls', 'ls .']}
        with patch('app.quest.generate_json', return_value={'quests': [item]}) as ai:
            quest = self.generate(track=' linux ', level=2, count=1).json()['generated'][0]
            self.assertIn('level 2', ai.call_args.args[0])
        self.assertEqual(quest['answers'], item['answers'])
        self.assertEqual(len(query('SELECT id FROM quest_answers WHERE quest_id=?', [quest['id']])), 2)
        catalog = self.catalog()
        self.assertEqual(catalog['quests_total'], 65)
        extra = catalog['tracks'][1]['quests'][-1]
        self.assertEqual((extra['xp_reward'], extra['difficulty']), (17, 'Intermediate'))
        self.assertNotIn('answers', extra)
        other = self.auth('student-2')
        self.assertEqual(self.catalog(other)['quests_total'], 64)
        self.assertEqual(self.complete(quest['id'], 'ls', other).status_code, 404)
        self.assertEqual(self.complete(quest['id'], 'ls').json()['xp_gained'], 22)
        self.assertTrue(self.catalog()['tracks'][0]['quests'][-1]['completed'])
        self.assertTrue(self.complete(quest['id'], 'ls').json()['already_completed'])
        self.assertEqual(self.catalog()['total_xp'], 22)

    def test_validation_ai_failure_and_semantic_grading(self):
        self.assertEqual(self.generate(track='git', level=4).status_code, 400)
        self.assertEqual(self.generate(track='git', count=21).status_code, 400)
        self.assertEqual(self.generate(track='other').status_code, 404)
        self.assertEqual(self.generate(track='git').status_code, 500)
        self.assertEqual(self.complete('missing', '').status_code, 404)
        self.assertEqual(self.complete('git-1', 'a' * 501).status_code, 400)
        with patch('app.quest.generate_json', return_value={'correct': False, 'feedback': 'Try again'}):
            self.assertEqual(self.complete('linux-1', 'home').json()['message'], 'Try again')
        with patch('app.quest.generate_json', return_value={'correct': True}):
            self.assertEqual(self.complete('linux-1', 'print working directory').json()['xp_gained'], 10)
