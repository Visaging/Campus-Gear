"""Synthetic dashboard, report, and paste fixtures. No app startup required."""
import json
import unittest

from app.portal_parsing import dashboard, normalize_attendance, parse_pasted, report_meta, report_rows


HTML = '''<div class="user-profile-link"><h6>Alex <small class="uid">26BCS00001</small></h6>
<img src="data:image/jpeg;base64,WFla"></div>
<p>Program: B.E. Computer Science &amp; Engineering | CGPA: 8.64</p>
<p>Semester 2 SGPA: 8.78 | Sem 1 SGPA: 8.5 | Sem 3 SGPA: 11</p>
<table><tr><th>Code</th><th>Subject</th><th>Semester</th><th>Marks</th><th>Grade</th></tr>
<tr><td>CS101</td><td>Intro to C</td><td>1</td><td>18/20</td><td>A</td></tr></table>
<table><tr><th>Qualification</th><th>Board</th><th>Year</th><th>Percentage</th></tr>
<tr><td>12th Senior Secondary</td><td>Board</td><td>2025</td><td>92.4%</td></tr></table>'''


class ParserTests(unittest.TestCase):
    def test_paste_formats(self):
        marks = parse_pasted('marks', 'DS | 16/20 | A | Sem 2\nPhysics | 72 | 1 | B+\nX | 1/0')
        self.assertEqual(marks[0], {'subject': 'DS', 'course': 'DS', 'marks': 16, 'max_marks': 20,
                                    'grade': 'A', 'semester': 2})
        self.assertEqual((marks[1]['grade'], marks[1]['semester']), ('B+', 1))
        self.assertEqual(marks[2]['max_marks'], 100)
        self.assertEqual(parse_pasted('qualifications', '10th\tSchool\t2023\t95%'),
                         [{'exam': '10th', 'institution': 'School', 'year': 2023, 'score': '95%'}])
        self.assertEqual(parse_pasted('timetable', ' Mon | Lab ')[0]['day'], 'Mon Lab')
        self.assertEqual(parse_pasted('other', '3, B')[0]['semester'], '3')
        self.assertEqual(parse_pasted('attendance', 'Math,NaN')[0]['attendance_pct'], 0)
        self.assertEqual(parse_pasted('profile', 'B.E. Electronics & Comm')[0]['branch'], 'ECE')

    def test_report_metadata_and_wrappers(self):
        self.assertEqual(report_meta("getReport('abc==', 'sess-42')"), ('abc==', 'sess-42'))
        self.assertEqual(report_meta('GetReport("rid-9"); CurrentSession(\'S2\')'), ('rid-9', 'S2'))
        self.assertEqual(report_meta("getReport('id', CurrentSession('S3'))"), ('id', 'S3'))
        self.assertEqual(report_meta("getReport('id', 'term/partial')"), ('id', 'term/partial'))
        rows = [{'Code': 'CSE101'}]
        for value in [rows, {'d': json.dumps(rows)}, {'d': {'Result': json.dumps(rows)}}]:
            self.assertEqual(report_rows(json.dumps(value)), rows)
        for body in ['{"d":"No Data Found"}', 'not JSON', '[]', 'null']:
            self.assertEqual(report_rows(body), [])

    def test_normalize_attendance(self):
        row = {'Code': 'CSE101', 'Title': 'Data Structures', 'EligibilityDelivered': '32',
               'EligibilityAttended': '28', 'Total_Delv': '40', 'Total_Attd': '20', 'Sem': 2,
               'ObtainedMarks': 12, 'MaxMarks': 15, 'LetterGrade': 'A', 'SGPA': 9, 'CGPA': 18}
        self.assertEqual(normalize_attendance(row), {
            'subject': 'Data Structures', 'code': 'CSE101', 'attended': 28, 'delivered': 32,
            'attendance_pct': 87.5, 'semester': 2, 'marks': 12, 'max_marks': 15, 'grade': 'A', 'sgpa': 9})
        fallback = normalize_attendance({'SubjectCode': 'MTH102', 'Name': 'Calculus', 'TotalDelivered': 40,
                                         'TotalAttended': 31, 'EligibilityDelivered': 0})
        self.assertEqual(fallback['attendance_pct'], 77.5)
        self.assertIsNone(normalize_attendance({'TotalDelivered': 1}))
        self.assertIsNone(normalize_attendance({'Title': 'No counts'}))

    def test_dashboard_and_profile(self):
        payload, avatar = dashboard(HTML, [], '')
        profile = payload['profile']
        self.assertEqual(profile['full_name'], 'Alex')
        self.assertEqual(avatar, 'data:image/jpeg;base64,WFla')
        self.assertEqual(profile['program'], 'B.E. Computer Science & Engineering')
        self.assertEqual((profile['branch'], profile['cgpa']), ('CSE', 8.64))
        self.assertEqual(profile['sgpa'], [{'semester': 1, 'sgpa': 8.5}, {'semester': 2, 'sgpa': 8.78}])
        self.assertEqual(profile['qualifications'][0]['year'], 2025)
        self.assertEqual(len(payload['records']), 1)
        self.assertEqual(payload['marks'][0]['max_marks'], 20)
        self.assertEqual(payload['marks'][0]['semester'], 1)
        self.assertIsNone(payload['semester'])
        structured = [{'name': 'Alex Example', 'Semester': 2, 'CGPA': 9, 'SGPA': 9.5}]
        payload, _ = dashboard(HTML, structured, '')
        self.assertEqual(payload['profile']['full_name'], 'Alex Example')
        self.assertEqual(payload['semester'], '2')
        self.assertEqual(payload['cgpa'], 9)
        self.assertEqual(payload['profile']['sgpa'][1]['sgpa'], 9.5)

    def test_dashboard_fallback_and_avatar_bounds(self):
        table = '<table><tr><td>Math</td><td>81%</td><td>9/10</td></tr></table>'
        payload, avatar = dashboard(table, [], '26BCS00001')
        self.assertEqual(payload['branch'], 'CSE')
        self.assertEqual(payload['records'][0]['attendance_pct'], 81)
        self.assertFalse(avatar)
        for image in ('data:image/png;base64,' + 'A' * 2_000_000, 'https://example.invalid/photo'):
            self.assertFalse(dashboard(HTML.replace('data:image/jpeg;base64,WFla', image), [], '')[1])
