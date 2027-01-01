"""Opportunity Radar: curated and live listings, profile matching and saved items."""

import json
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
from urllib.parse import urlsplit
from uuid import uuid4

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, StrictBool

from . import config
from .ai import generate_json
from .auth import current_user
from .db import batch, execute, fetch_one, query, records
from .opportunity_data import CATALOG, Opportunity, student_fingerprint

router = APIRouter()


class ApplyRequest(BaseModel):
    opportunity_id: str = ''
    saved: StrictBool | None = None


class ExplainRequest(BaseModel):
    opportunity_description: str = ''
    student_profile: str = ''


_COLUMNS = ','.join(Opportunity._fields)
_INSERT = f'''INSERT INTO opportunities ({_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET title=excluded.title,description=excluded.description,
              source_url=excluded.source_url,deadline=excluded.deadline'''
_SEED = _INSERT + ''',opportunity_type=excluded.opportunity_type,min_cgpa=excluded.min_cgpa,
                     eligible_branches=excluded.eligible_branches,eligible_years=excluded.eligible_years'''
_INSERT_MATCH = '''INSERT INTO opp_matches (id,user_id,opportunity_id,match_score,is_notified)
                   SELECT ?,?,?,?,? WHERE NOT EXISTS (
                       SELECT 1 FROM opp_matches WHERE user_id=? AND opportunity_id=?)'''


def _string(value, default: str = '') -> str:
    return value if isinstance(value, str) else default


def _branch_code(text: str, *, program: bool = False) -> str:
    upper = text.upper()
    if 'CSE' in upper or 'BCS' in upper or (program and 'COMPUTER' in upper):
        return 'CSE'
    if 'ECE' in upper or 'BEC' in upper or (program and 'ELECTRONICS' in upper):
        return 'ECE'
    if 'BCA' in upper or 'MCA' in upper or 'IT' in upper:
        return 'IT'
    if 'MECH' in upper or 'BME' in upper:
        return 'ME'
    return ''


def _infer_branch(user_id: str) -> str:
    try:
        snapshots = query('''SELECT ps.payload FROM portal_snapshots ps
                             JOIN portal_accounts pa ON ps.portal_account_id=pa.id WHERE pa.user_id=?
                             ORDER BY ps.captured_at DESC,ps.rowid DESC LIMIT 3''', [user_id])
    except Exception:
        # Portal sync is optional; a profile without a portal can still be matched.
        return ''
    for row in snapshots:
        raw = _string(row[0])
        try:
            snapshot = json.loads(raw)
        except (ValueError, RecursionError):
            snapshot = None
        if isinstance(snapshot, dict):
            branch = _string(snapshot.get('branch')).strip() or _branch_code(
                _string(snapshot.get('program')), program=True)
            if branch:
                return branch
        # Legacy snapshots sometimes contain just a program code, not JSON.
        if branch := _branch_code(raw):
            return branch
    return ''


def _profile(user_id: str) -> dict:
    row = fetch_one('SELECT branch,year,semester,cgpa FROM users WHERE id=?', [user_id]) or {}
    branch = row.get('branch') or ''
    if not branch.strip():
        branch = _infer_branch(user_id) or branch
    return {'branch': branch, 'year': row.get('year') or 0, 'semester': row.get('semester') or 0,
            'cgpa': row.get('cgpa') or 0.0}


def _deadline(text: str) -> date | None:
    try:
        return datetime.strptime(text.strip(), '%Y-%m-%d').date()
    except ValueError:
        return None


def _score(item: dict, profile: dict, days_left: int | None) -> tuple[float, bool]:
    score, eligible = 30.0, True
    branch = profile['branch'].strip().lower()
    branches = item['eligible_branches'].lower()
    if branches == 'all':
        score += 20
    elif not branch:
        score += 10
    elif any(p and (branch in p or p in branch) for p in map(str.strip, branches.split(','))):
        score += 20
    else:
        eligible = False

    if profile['year'] <= 0:
        score += 10
    elif str(profile['year']) in map(str.strip, item['eligible_years'].split(',')):
        score += 20
    else:
        eligible = False

    if item['min_cgpa'] <= 0:
        score += 15
    elif profile['cgpa'] <= 0:
        score += 10
    elif profile['cgpa'] + 1e-9 >= item['min_cgpa']:
        score += 15
    else:
        eligible = False

    if days_left is not None:
        if days_left < 0:
            eligible = False
        else:
            score += 15 if days_left <= 30 else 5
    return min(100.0, score), eligible


_FEEDS = {
    'internshala': 'https://internshala.com/internships/computer-science-internship',
    'devpost': 'https://devpost.com/api/hackathons?status[]=open&order_by=deadline&per_page=10',
    'unstop': 'https://unstop.com/api/public/opportunity/search-result?opportunity=hackathons&oppstatus=open&per_page=10',
}
_ALLOWED_HOSTS = ('internshala.com', 'devpost.com', 'unstop.com')


def _safe_url(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ''
        # Reading port validates malformed or out-of-range port numbers.
        _ = parsed.port
    except ValueError:
        return False
    if parsed.scheme != 'https' or parsed.username is not None or '\\' in parsed.netloc:
        return False
    if not host or any(c.isspace() for c in host):
        return False
    return any(host == domain or host.endswith('.' + domain) for domain in _ALLOWED_HOSTS)


def _live(source: str, url: str, title: str, description: str, deadline: str) -> Opportunity:
    internship = source == 'internshala'
    return Opportunity(f'live-{source}-{student_fingerprint(source, url)}', title[:160], description[:360],
                       'internship' if internship else 'hackathon', url, deadline,
                       eligible_branches='CSE,IT,ECE' if internship else 'ALL')


class _InternshalaParser(HTMLParser):
    """Collect only the first title, company and stipend subtree of each card."""

    _VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}

    def __init__(self):
        super().__init__()
        self.cards: list[dict] = []
        self.stack: list[tuple[str, set[str]]] = []
        self.active: list[tuple[int, dict]] = []
        self.captures: list[tuple[int, list[str]]] = []

    def handle_starttag(self, tag, attrs):
        if tag in self._VOID:
            return
        attrs = dict(attrs)
        classes = set((attrs.get('class') or '').split())
        depth = len(self.stack)
        if self.active:
            fields = []
            if tag == 'a' and ('job-title-href' in classes or any(t in ('h3', 'h4') for t, _ in self.stack)):
                fields.append('title')
            if classes & {'company-name', 'company_name', 'link_display_like_text'}:
                fields.append('company')
            if 'stipend' in classes or ('item_body' in classes and any('stipend_container' in c for _, c in self.stack)):
                fields.append('stipend')
            for _, card in self.active:
                for field in fields:
                    if field not in card:
                        card[field] = []
                        self.captures.append((depth, card[field]))
                        if field == 'title':
                            card['href'] = (attrs.get('href') or '').strip()
        if tag == 'div' and classes & {'individual_internship', 'internship_meta'} and len(self.cards) < 12:
            self.cards.append({})
            self.active.append((depth, self.cards[-1]))
        self.stack.append((tag, classes))

    def handle_endtag(self, tag):
        if tag in self._VOID:
            return
        for depth in range(len(self.stack) - 1, -1, -1):
            if self.stack[depth][0] == tag:
                del self.stack[depth:]
                self.active = [entry for entry in self.active if entry[0] < depth]
                self.captures = [entry for entry in self.captures if entry[0] < depth]
                break

    def handle_data(self, data):
        for _, fragments in self.captures:
            fragments.append(data)


def _internships(html: str, today: date) -> list[Opportunity]:
    parser = _InternshalaParser()
    parser.feed(html)
    parser.close()
    deadline = (today + timedelta(days=30)).isoformat()
    seen = set()
    listings = []
    for card in parser.cards:
        title, company, stipend = (' '.join(''.join(card.get(key, [])).split())
                                   for key in ('title', 'company', 'stipend'))
        if len(title.encode()) < 3:
            continue
        href = card['href'].split('?', 1)[0].split('#', 1)[0]
        if href.startswith('https://'):
            url = href
        elif href.startswith('/'):
            url = 'https://internshala.com' + href
        else:
            url = _FEEDS['internshala']
        if url in seen or not _safe_url(url):
            continue
        seen.add(url)
        parts = []
        if company:
            parts.append('Company: ' + company)
        if stipend:
            parts.append('Stipend: ' + stipend)
        parts.append('Live listing from Internshala')
        listings.append(_live('internshala', url, title, ' · '.join(parts), deadline))
    return listings


def _hackathons(source: str, body: str, today: date) -> list[Opportunity]:
    data = json.loads(body)
    for key in (('hackathons',) if source == 'devpost' else ('data', 'data')):
        data = data.get(key) if isinstance(data, dict) else None
    if not isinstance(data, list):
        return []
    default = (today + timedelta(days=45 if source == 'devpost' else 30)).isoformat()
    listings = []
    for item in data[:10]:
        if not isinstance(item, dict):
            continue
        title = _string(item.get('title')).strip()
        if not title:
            continue
        deadline = default
        if source == 'devpost':
            url = _string(item.get('url')).strip()
            org = _string(item.get('organization_name'), 'Devpost').strip()
            description = f'Hosted by {org} on Devpost'
            if prize := _string(item.get('prize_amount')).strip():
                description += ' · Prizes: ' + prize
        else:
            slug = _string(item.get('public_url')).strip()
            if not slug:
                continue
            url = slug if slug.startswith('https://') else 'https://unstop.com/' + slug.lstrip('/')
            end = _string(item.get('end_date'))[:10]
            if len(end) == 10 and _deadline(end):
                deadline = end
            organisation = item.get('organisation')
            name = organisation.get('name') if isinstance(organisation, dict) else None
            description = 'Live hackathon on Unstop · Organizer: ' + _string(name, 'Unstop')
        if _safe_url(url):
            listings.append(_live(source, url, title, description, deadline))
    return listings


def _refresh(today: date) -> dict:
    sources = []
    written = 0
    for source, url in _FEEDS.items():
        if not _safe_url(url):
            continue
        try:
            response = requests.get(url, timeout=8, allow_redirects=False,
                                    headers={'User-Agent': 'CampusGearBot/1.0 (+https://campusgear.local)'})
            if not 200 <= response.status_code < 300:
                continue
            rows = (_internships(response.text, today) if source == 'internshala'
                    else _hackathons(source, response.text, today))
        except (requests.RequestException, ValueError, RecursionError):
            continue
        if rows:
            sources.append(source)
        # Refresh is best-effort: preserve previous listings even when one feed or write fails.
        for row in rows:
            try:
                execute(_INSERT, list(row))
            except Exception:
                continue
            written += 1
    return {'live_sources_ok': sources, 'live_refreshed': written}


@router.get('/opportunities')
def list_opportunities(opp_type: str = Query('', alias='type'), refresh: bool = False,
                       user_id: str = Depends(current_user)):
    batch([(_SEED, list(item)) for item in CATALOG])
    today = datetime.now(timezone.utc).date()
    live = _refresh(today) if refresh else {}
    profile = _profile(user_id)
    rows = records(f'SELECT {_COLUMNS} FROM opportunities ORDER BY created_at,rowid')
    matches = {oid: (mid, bool(saved)) for mid, oid, saved in query(
        'SELECT id,opportunity_id,is_notified FROM opp_matches WHERE user_id=?', [user_id])}
    kind = opp_type.strip().lower()
    items, writes = [], []
    for row in rows:
        if kind not in ('', 'all', (row['opportunity_type'] or '').lower()):
            continue
        for field in Opportunity._fields:
            if row[field] is None:
                row[field] = 0.0 if field == 'min_cgpa' else ''
        deadline = _deadline(row['deadline'])
        days = (deadline - today).days if deadline else None
        score, eligible = _score(row, profile, days)
        oid = row['id']
        match_id, saved = matches.get(oid, (None, False))
        if match_id is None:
            writes.append((_INSERT_MATCH, [str(uuid4()), user_id, oid, score, 0, user_id, oid]))
        else:
            writes.append(('UPDATE opp_matches SET match_score=? WHERE id=? AND user_id=?', [score, match_id, user_id]))
        items.append({**row, 'match_score': score, 'eligible': eligible, 'saved': saved, 'days_left': days})
    if writes:
        batch(writes)
    items.sort(key=lambda o: (-o['match_score'], o['days_left'] is None, o['days_left']))
    return {'profile': profile, 'opportunities': items, **live}


@router.post('/opportunities/apply')
def apply(body: ApplyRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(body.opportunity_id) <= 128:
        raise HTTPException(400, 'opportunity_id is required (max 128 characters)')
    oid = body.opportunity_id.strip()
    if not oid:
        raise HTTPException(400, 'opportunity_id is required')
    row = fetch_one('SELECT title FROM opportunities WHERE id=?', [oid])
    if row is None:
        raise HTTPException(404, f"opportunity '{oid}' not found")
    saved = body.saved is not False
    writes = []
    if saved:
        writes.append((_INSERT_MATCH, [str(uuid4()), user_id, oid, 0.0, 1, user_id, oid]))
    writes.append(('''UPDATE opp_matches SET is_notified=? WHERE id=(
                      SELECT id FROM opp_matches WHERE user_id=? AND opportunity_id=? LIMIT 1)''',
                   [int(saved), user_id, oid]))
    batch(writes)
    return {'saved': saved, 'opportunity_id': oid, 'title': row['title']}


@router.post('/opportunities/ai-match-explain')
def explain(body: ExplainRequest):
    if not 1 <= len(body.opportunity_description) <= 2000:
        raise HTTPException(400, 'opportunity description is required')
    if not 1 <= len(body.student_profile) <= 2000:
        raise HTTPException(400, 'student profile is required')
    result = generate_json(
        'Explain why this opportunity is a good match for a student. '
        f'Opportunity: {body.opportunity_description.strip()}. Student profile: {body.student_profile.strip()}. '
        'Return ONLY JSON: {"explanation": "concise match explanation text"}'
    )
    if isinstance(result, dict):
        text = _string(result.get('explanation'), 'No explanation generated.')
    elif config.openrouter_api_key() or config.gemini_api_key():
        text = 'Could not generate AI match explanation. Please try again later.'
    else:
        text = 'AI unavailable — set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI match explanations.'
    return {'explanation': text}
