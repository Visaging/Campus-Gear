from unittest.mock import patch

from tests.support import ApiCase


class StudentInputs(ApiCase):
    def test_invalid_fields(self):
        cases = [('/profile', {'year': 7}), ('/profile', {'semester': -1}), ('/profile', {'cgpa': 10.1}),
                 ('/profile', {'branch': 'x' * 61}), ('/profile', {'skills': 'x' * 1001}),
                 ('/pass/claim', {'pass_id': ' '}), ('/pass/claim', {'pass_id': 'x' * 129}),
                 ('/opportunities/apply', {'opportunity_id': ' '}),
                 ('/opportunities/apply', {'opportunity_id': 'x' * 129}),
                 ('/opportunities/ai-match-explain', {'opportunity_description': '', 'student_profile': 'CSE'}),
                 ('/opportunities/ai-match-explain', {'opportunity_description': 'x', 'student_profile': 'y' * 2001}),
                 ('/resume/ai-summary', {'details': ''}), ('/resume/generate', {'projects': ['p'] * 21}),
                 ('/resume/generate', {'experience': ['e'] * 21}), ('/resume/generate', {'education': 'e' * 2001}),
                 ('/resume/generate', {'template': 'x' * 33}), ('/resume/generate', {'title': 'x' * 151}),
                 ('/resume/generate', {'skills': 'x' * 1001}), ('/gig/profile', {'skill': '  '}),
                 ('/gig/profile', {'skill': 'x', 'pricing': 'x' * 201}),
                 ('/gig/profile', {'skill': 'x', 'packages': ['p'] * 21}), ('/gig/bookmark', {'profile_id': ' '}),
                 ('/gig/ideas/generate', {'skills': 'x' * 201}), ('/gig/ideas/generate', {'skills': 'x', 'count': 0}),
                 ('/sprint/join', {'challenge_name': ' '}), ('/sprint/join', {'challenge_name': 'x' * 101}),
                 ('/sprint/day', {'sprint_id': ' '}), ('/sprint/day', {'sprint_id': 'x', 'note': 'n' * 1001}),
                 ('/sprint/day', {'sprint_id': 'x', 'project_url': 'x' * 501}),
                 ('/sprint/ai-challenges', {'skills': 'x', 'count': 21}), ('/sprint/ai-challenges', {'skills': ''})]
        for path, body in cases:
            with self.subTest(path=path, fields=list(body)):
                response = self.client.post(path, headers=self.headers, json=body)
                self.assertEqual(response.status_code, 400)
                self.assertIsInstance(response.json()['error'], str)

    def test_public_ai_text_routes(self):
        cases = [('resume', '/resume/ai-summary', {'details': ' Python '}, 'summary'),
                 ('opportunities', '/opportunities/ai-match-explain',
                  {'opportunity_description': ' Python ', 'student_profile': ' CSE '}, 'explanation')]
        for module, path, body, key in cases:
            with self.subTest(path=path):
                unavailable = self.client.post(path, json=body).json()[key]
                self.assertTrue(unavailable.startswith('AI unavailable'))
                with patch('app.' + module + '.generate_json', side_effect=[{key: 'answer'}, {key: 1}, None]) as ai:
                    self.assertEqual(self.client.post(path, json=body).json(), {key: 'answer'})
                    self.assertIn('Python', ai.call_args.args[0])
                    self.assertEqual(self.client.post(path, json=body).json(), {key: f'No {key} generated.'})
                    with patch('app.config.openrouter_api_key', return_value='configured'):
                        failed = self.client.post(path, json=body).json()[key]
                    self.assertTrue(failed.startswith('Could not generate AI'))

    def test_public_ai_gig_ideas(self):
        path = '/gig/ideas/generate'
        body = {'skills': 'SQL', 'count': 2}
        self.assertEqual(self.client.post(path, json=body).json(), {'ideas': []})
        ideas = [{'title': 'Reports', 'first_steps': [43, 'Start'], 'platforms': ['Campus', False]}, {}, {}]
        for result in ({'ideas': ideas}, {'items': ideas}, ideas):
            with patch('app.gig.generate_json', return_value=result) as ai:
                data = self.client.post(path, json=body).json()['ideas']
                self.assertIn('SQL', ai.call_args.args[0])
                self.assertEqual(len(data), 2)
                self.assertEqual((data[0]['first_steps'], data[0]['platforms']), (['Start'], ['Campus']))
                self.assertEqual(data[1], {'title': 'Untitled Idea', 'category': 'Development',
                                          'price_range': '₹500–1500', 'first_steps': [], 'platforms': []})

    def test_public_ai_sprints(self):
        path = '/sprint/ai-challenges'
        body = {'skills': 'Rust', 'count': 1}
        missing = self.client.post(path, json=body).json()['challenges'][0]
        self.assertEqual((missing['name'], missing['total_days']), ('AI unavailable', 0))
        idea = {'name': 'CLI', 'description': 'Build', 'total_days': 40, 'level': 'beginner',
                'category': 'Tools', 'skills': ['Rust', 1]}
        raw = [idea, {}, {**idea, 'skills': None}, {**idea, 'total_days': True}, {**idea, 'total_days': -2}]
        with patch('app.sprint.generate_json', return_value={'challenges': raw}):
            data = self.client.post(path, json=body).json()['challenges']
        self.assertEqual(data, [{**idea, 'total_days': d, 'skills': ['Rust']} for d in [30, 1]])
        with patch('app.sprint.generate_json', return_value=None), patch('app.config.gemini_api_key', return_value='configured'):
            self.assertEqual(self.client.post(path, json=body).json(), {'challenges': []})
