"""Offline transforms for pasted records, CUIMS dashboard HTML and report JSON."""
import json
import math
import re
from html.parser import HTMLParser


_BRANCHES = (
    ('AI/ML', ('BAI', 'AIML', 'AI & ML', 'ARTIFICIAL INTELLIGENCE')),
    ('Data Science', ('BDS', 'DATA SCIENCE')), ('CSE', ('BCS', 'CSE', 'COMPUTER SCIENCE')),
    ('IT', ('BIT', 'INFORMATION TECH', ' B.IT')), ('ECE', ('BEC', 'ECE', 'ELECTRONICS')),
    ('EEE', ('BEE', 'ELECTRICAL')), ('ME', ('BME', 'MECHANICAL')), ('CE', ('BCE', 'CIVIL')),
    ('BBA', ('BBA', 'BUSINESS ADMIN')), ('MBA', ('MBA',)), ('BCA', ('BCA', 'COMPUTER APPLICATION')),
    ('MCA', ('MCA',)), ('B.Com', ('BCOM', 'B.COM', 'COMMERCE')),
)


def _branch(uid, program):
    text = f'{uid} {program}'.upper()
    return next((branch for branch, keys in _BRANCHES if any(k in text for k in keys)), '')


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        n = float(value.strip().rstrip('%') if isinstance(value, str) else value)
    except (ValueError, OverflowError):
        return None
    return n if math.isfinite(n) else None


def _semester(text):
    match = re.search(r'\b(\d{1,2})\b', text)
    return int(match[1]) if match else None


def _marks(text):
    raw, sep, maximum = text.partition('/')
    score = _number(raw)
    if score is None:
        return {}
    if not sep:
        return {'marks': score}
    total = _number(maximum)
    return {'marks': score, 'max_marks': total} if total and total > 0 else {}


def _education(parts, *, from_html=False):
    year = next((int(p) for p in parts if re.fullmatch('[0-9]{4}', p)
                 and (not from_html or 1980 <= int(p) <= 2035)), None)
    score = next((p for p in parts[1:] if 0 < (_number(p) or 0) <= 100), '')
    return {'exam': parts[0], 'institution': parts[1] if len(parts) > 1 else '', 'year': year, 'score': score}


def _pasted_row(kind, line, parts):
    first = parts[0]
    second = parts[1] if len(parts) > 1 else ''
    if kind == 'attendance':
        row = {'subject': first, 'attendance_pct': _number(second) or 0.0}
        if len(parts) > 2 and (sem := _semester(parts[2])) is not None:
            row['semester'] = sem
        return row
    if kind == 'marks':
        row = {'subject': first, 'course': first, 'marks': 0.0, 'max_marks': 100.0, **_marks(second)}
        for index, value in enumerate(parts[2:4]):
            sem = _semester(value)
            if sem is not None and (index == 1 or 'sem' in value.lower() or (1 <= sem <= 12 and len(value) <= 2)):
                row['semester'] = sem
            else:
                row.setdefault('grade', value)
        return row
    if kind in ('education', 'qualifications'):
        return _education(parts)
    if kind == 'profile':
        if 'cgpa' in line.lower():
            for part in parts:
                match = re.search(r'\b\d{1,2}(?:\.\d+)?\b', part)
                if match and 0 < float(match[0]) <= 10:
                    return {'cgpa': float(match[0])}
        row = {'program': first, 'details': line}
        if branch := _branch('', first):
            row['branch'] = branch
        return row
    if kind == 'timetable':
        return {'day': ' '.join(parts), 'details': line}
    return {'semester': first, 'details': line}


def parse_pasted(kind, raw_text):
    rows = []
    for line in raw_text.splitlines():
        parts = [p.strip() for p in re.split(r'[\t|,]', line) if p.strip()]
        if parts:
            rows.append(_pasted_row(kind, line.strip(), parts))
    return rows


def report_meta(html):
    # Prefer a complete pair over earlier one-argument calls. Never read a
    # prefix of a quoted term or the function name in CurrentSession(...).
    report_id = r'''\bgetReport\s*\(\s*['"]([^'"\r\n]+)['"]'''
    term = r'''(?:['"]([^'"\r\n]+)['"]|([\w-]+))\s*\)'''
    pair = re.search(report_id + r'\s*,\s*' + term, html, re.I)
    if pair:
        return pair[1], pair[2] or pair[3]
    report = re.search(report_id, html, re.I)
    if not report:
        return '', ''
    session = re.search(r'\bCurrentSession\s*\(\s*' + term, html, re.I)
    return report[1], (session[1] or session[2]) if session else ''


def report_rows(body, *, strict=False):
    """ASP.NET sometimes serializes an already JSON-encoded list under d/Result."""
    value = body
    for _ in range(5):
        if isinstance(value, dict):
            value = value.get('d', value.get('Result'))
        elif isinstance(value, str):
            if value.strip().lower() == 'no data found':
                return []
            try:
                value = json.loads(value)
            except (ValueError, RecursionError):
                break
        else:
            break
    if isinstance(value, list):
        rows = [row for row in value if isinstance(row, dict)]
        if not strict or len(rows) == len(value):
            return rows
    if strict:
        raise ValueError('Invalid CUIMS report format')
    return []


def _text(row, *keys):
    return next((row[k].strip() for k in keys if isinstance(row.get(k), str) and row[k].strip()), '')


def _numeric(row, *keys):
    return next((n for k in keys if (n := _number(row.get(k))) is not None), None)


def _report_semester(row):
    value = _numeric(row, 'Semester', 'Sem', 'semester') or 0
    return math.floor(value + 0.5) if 0 < value < 100 else 0


def normalize_attendance(row):
    code = _text(row, 'Code', 'SubjectCode')
    title = _text(row, 'Title', 'Subject', 'Name') or code
    attended, delivered = _number(row.get('EligibilityAttended')), _number(row.get('EligibilityDelivered'))
    if attended is None or delivered is None or delivered <= 0:
        total = _numeric(row, 'Total_Attd', 'TotalAttended'), _numeric(row, 'Total_Delv', 'TotalDelivered')
        if None not in total:
            attended, delivered = total
    if not title or attended is None or delivered is None:
        return None
    scaled = attended / delivered * 1000 if delivered > 0 else 0
    if not math.isfinite(scaled):
        return None
    record = {'subject': title, 'attended': attended, 'delivered': delivered,
              'attendance_pct': math.floor(scaled + 0.5) / 10}
    if code:
        record['code'] = code
    if semester := _report_semester(row):
        record['semester'] = semester
    if (marks := _numeric(row, 'Marks', 'ObtainedMarks', 'InternalMarks', 'marks')) is not None:
        record['marks'] = marks
    if (maximum := _numeric(row, 'MaxMarks', 'TotalMarks', 'max_marks')) and maximum > 0:
        record['max_marks'] = maximum
    if grade := _text(row, 'Grade', 'grade', 'LetterGrade'):
        record['grade'] = grade
    for key in ('sgpa', 'cgpa'):
        value = _numeric(row, key.upper(), key)
        if value and 0 < value <= 10:
            record[key] = value
    return record


class _DashboardHTML(HTMLParser):
    """Read only visible text, simple tables, and the profile header. Never load resources."""
    def __init__(self):
        super().__init__()
        self.tables = []
        self.visible = []
        self.avatar = ''
        self.name = ''
        self.uid = ''
        self._table_stack = []
        self._profile_tag = None
        self._in_name = self._in_uid = self._hidden = False

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        classes = (attr.get('class') or '').split()
        if tag in ('script', 'style'):
            self._hidden = True
        if 'user-profile-link' in classes:
            self._profile_tag = tag
        if self._profile_tag:
            if tag == 'h6':
                self._in_name = True
            if 'uid' in classes:
                self._in_uid = True
            if tag == 'img' and not self.avatar:
                url = attr.get('src') or ''
                if len(url) <= 2_000_000 and re.fullmatch(r'data:image/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+=*', url, re.I):
                    self.avatar = url
        if tag == 'table':
            table = []
            self.tables.append(table)
            self._table_stack.append(table)
        elif self._table_stack:
            table = self._table_stack[-1]
            if tag == 'tr':
                table.append([])
            elif tag in ('td', 'th') and table:
                table[-1].append((tag, []))

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self._hidden = False
        if tag == self._profile_tag:
            self._profile_tag = None
            self._in_name = self._in_uid = False
        if tag == 'h6':
            self._in_name = False
        if tag in ('small', 'span', 'h6'):
            self._in_uid = False
        if tag == 'table' and self._table_stack:
            self._table_stack.pop()

    def handle_data(self, data):
        text = ' '.join(data.split())
        if self._hidden or not text:
            return
        self.visible.append(text)
        if self._in_uid:
            self.uid = text
        elif self._in_name and not self.name:
            self.name = text
        if self._table_stack:
            table = self._table_stack[-1]
            if table and table[-1]:
                table[-1][-1][1].append(text)


def _column(label):
    if 'code' in label:
        return 'code'
    if any(s in label for s in ('subject', 'course', 'title', 'name')):
        return 'subject'
    if 'sem' in label:
        return 'semester'
    if 'max' in label or ('total' in label and 'mark' in label):
        return 'max_marks'
    if 'attend' in label or '%' in label:
        return 'attendance_pct'
    if any(s in label for s in ('mark', 'score', 'obtained')):
        return 'marks'
    return next((k for k in ('grade', 'sgpa', 'cgpa') if k in label), '')


def _course_row(headers, cells):
    row = {}
    for key, value in zip(headers, cells):
        if not key or not value:
            continue
        if key in ('code', 'subject', 'grade'):
            row[key] = value
        elif key == 'marks':
            row.update(_marks(value))
        else:
            n = _semester(value) if key == 'semester' else _number(value)
            if n is not None:
                row[key] = n
    if 'code' in row:
        row.setdefault('subject', row['code'])
    if headers:
        if 'subject' in row and row.keys() & {'attendance_pct', 'marks', 'grade', 'sgpa', 'cgpa'}:
            return row
        return None

    # Headerless legacy rows need a percentage, a score fraction, or both numeric fields.
    if len(cells) < 3 or not cells[0]:
        return None
    marks = _marks(cells[2])
    pct = _number(cells[1])
    if pct is not None and 0 <= pct <= 100 and (cells[1].endswith('%') or marks):
        return {'subject': cells[0], 'attendance_pct': pct, **marks}
    if 'max_marks' in marks:
        return {'subject': cells[0], **marks}
    return None


def _tables(tables):
    courses, education = [], []
    for table in tables:
        headers = []
        is_education = False
        for cells in table:
            values = [' '.join(parts) for _, parts in cells]
            if len(values) < 2:
                continue
            text = ' '.join(values).lower()
            if any(tag == 'th' for tag, _ in cells) or (not headers and
                    re.search(r'\b(subject|course|attendance|marks|grade|qualification|exam)\b', text)
                    and not any(_number(value) is not None for value in values)):
                is_education = bool(re.search('qualification|board|institution|school|degree|exam.*year', text))
                headers = [_column(value.lower()) for value in values]
                continue
            if re.search(r'10th|12th|matric|high school|senior secondary|intermediate|diploma|b\.tech|b\.e\.|bca|b\.?sc', text):
                education.append(_education(values, from_html=True))
                if not headers:
                    continue
            if not is_education and (row := _course_row(headers, values)):
                courses.append(row)
    return courses, education


class DashboardIdentityMismatch(ValueError):
    """The dashboard does not belong to the connected student."""


def _dashboard_page(html, expected_id):
    doc = _DashboardHTML()
    doc.feed(html)
    doc.close()
    if doc.uid and expected_id and doc.uid.casefold() != expected_id.casefold():
        raise DashboardIdentityMismatch('Unexpected dashboard identity')
    return doc


def dashboard(html, rows, portal_id, landing_html='', *, allow_landing_tables=False):
    """Return the portable snapshot and a separate inline avatar for the account."""
    doc = _dashboard_page(html, portal_id)
    landing = _dashboard_page(landing_html, portal_id or doc.uid) if landing_html else None
    courses, qualifications = _tables(doc.tables)
    text = ' '.join(doc.visible)[:40_000]
    name = program = ''
    semester = cgpa = 0
    grades = {}
    for row in rows:
        name = name or _text(row, 'name')
        program = program or _text(row, 'Program', 'ProgramName', 'Course', 'Branch')
        sem = _report_semester(row)
        semester = semester or sem
        value = _numeric(row, 'CGPA', 'cgpa') or 0
        if not cgpa and 0 < value <= 10:
            cgpa = value
        value = _numeric(row, 'SGPA', 'sgpa') or 0
        if 1 <= sem <= 12 and 0 < value <= 10:
            grades.setdefault(sem, value)
    if not program and (match := re.search(r'(?:Program(?:me)?|Course|Degree)\s*[:-]\s*([^|]{3,80})', text, re.I)):
        program = match[1].strip().rstrip('.,;')
    if not cgpa and (match := re.search(r'CGPA\s*[:-]?\s*(\d{1,2}(?:\.\d+)?)', text, re.I)):
        if 0 < float(match[1]) <= 10:
            cgpa = float(match[1])
    for sem, grade in re.findall(r'Sem(?:ester)?\s*[-:#]?\s*(\d{1,2})\D{0,24}SGPA\s*[:-]?\s*(\d{1,2}(?:\.\d+)?)', text, re.I):
        if 1 <= int(sem) <= 12 and 0 < float(grade) <= 10:
            grades.setdefault(int(sem), float(grade))
    branch = _branch(doc.uid, program) or _branch(portal_id, program)
    profile = {'full_name': name or doc.name, 'program': program, 'branch': branch,
               'semester': semester, 'cgpa': cgpa, 'qualifications': qualifications,
               'sgpa': [{'semester': s, 'sgpa': g} for s, g in sorted(grades.items())]}
    attendance = [record for row in rows if (record := normalize_attendance(row))]
    if rows and not attendance and not any(_text(row, 'Code', 'SubjectCode', 'Title', 'Subject', 'name') for row in rows):
        raise ValueError('Unexpected dashboard rows')
    # StudentHome tables contain navigation, not course data. Still check its UID above.
    if allow_landing_tables and not attendance and landing is not None:
        attendance, _ = _tables(landing.tables)
    return {'source': 'captcha_sync', 'automated': True, 'program': program, 'branch': branch,
            'semester': str(semester) if semester else None, 'cgpa': cgpa or None, 'profile': profile,
            'marks': [row for row in courses if 'marks' in row or 'grade' in row],
            'records': attendance or courses}, doc.avatar
