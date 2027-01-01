"""Reference-based links: authorize publication once, resolve owned data on each public read."""

import json
import logging
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from .auth import user_id_from_headers
from .cal import public_events
from .campusmap import catalog_json
from .db import execute, fetch_one, records
from .guessr import player_stats
from .quest_data import SEEDS, TRACKS

router = APIRouter()
logger = logging.getLogger(__name__)


class CreateShare(BaseModel, strict=True):
    share_type: str
    ref_id: str
    owner_id: str
    expires_in_minutes: int | None = None

    def check(self) -> None:
        for field, limit in (('share_type', 64), ('ref_id', 200), ('owner_id', 200)):
            value = getattr(self, field)
            if not value.strip() or len(value) > limit:
                raise HTTPException(400, f'{field} is required')
        if self.share_type not in _BUILDERS:
            raise HTTPException(400, f"unknown share_type '{self.share_type}'; expected one of: {', '.join(_BUILDERS)}")

    def expiration(self) -> str | None:
        if self.expires_in_minutes is None:
            return None
        if self.expires_in_minutes < 0:
            raise HTTPException(400, 'expires_in_minutes must be non-negative')
        try:
            return (datetime.now(timezone.utc) + timedelta(minutes=self.expires_in_minutes)).isoformat()
        except OverflowError as exc:
            raise HTTPException(400, 'expires_in_minutes is too large') from exc


# Only these types interpret ref_id as an individual record. The others use the
# authenticated owner for all queries, irrespective of the client display reference.
_REFERENCE_TABLES = {
    'gap_report': 'gap_snapshots', 'resume': 'resumes', 'portfolio': 'resumes',
    'sprint_card': 'sprints', 'viva_card': 'viva_sessions', 'toast_card': 'speaking_sessions',
    'gig_card': 'gig_profiles',
}
_EXACT = {'resume', 'sprint_card', 'viva_card', 'toast_card'}
_PUBLIC = {'campus_map', 'cal_card'}


def _reference(kind: str, ref: str) -> dict | None:
    if kind == 'mock_paper':
        # An exact paper takes precedence over the newest-paper-for-course fallback.
        return fetch_one('''SELECT c.user_id FROM pyq_papers p LEFT JOIN courses c ON c.id=p.course_id
                            WHERE p.id=? UNION ALL SELECT user_id FROM courses WHERE id=? LIMIT 1''', [ref, ref])
    table = _REFERENCE_TABLES.get(kind)
    if table:
        return fetch_one(f'SELECT user_id FROM {table} WHERE id=?', [ref])
    return None


@router.post('/share')
def create_share(body: CreateShare, authorization: str | None = Header(None)) -> dict:
    body.check()
    expires_at = body.expiration()
    kind, ref, owner = body.share_type, body.ref_id, body.owner_id
    publisher = user_id_from_headers(authorization) if authorization is not None else None
    if not fetch_one('SELECT id FROM users WHERE id=?', [owner]):
        raise HTTPException(400, f"owner '{owner}' does not exist; register via POST /auth/register first")
    if publisher is not None and publisher != owner:
        raise HTTPException(403, 'only the owner can publish this share')

    target = _reference(kind, ref)
    if publisher is None:
        # The deployment smoke check creates a placeholder, not a grant to read
        # any paper that might later be created with the same reference.
        if kind not in _PUBLIC and not (kind == 'mock_paper' and target is None):
            raise HTTPException(401, 'authentication required to share private data')
    elif (target is not None and target['user_id'] != owner) or (target is None and kind in _EXACT):
        raise HTTPException(404, 'share artifact not found')

    # Never persist client-supplied metadata or payload. Remember exact references
    # so deletion or transfer cannot silently republish a different private record.
    metadata = json.dumps({'publisher_id': publisher, 'exact': target is not None})
    link_id = str(uuid4())
    slug = link_id[:8]
    execute('''INSERT INTO share_links (id, slug, share_type, ref_id, owner_id, metadata, expires_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)''', [link_id, slug, kind, ref, owner, metadata, expires_at])
    return {'slug': slug, 'url': '/s/' + slug}


def _expired(raw: str | None) -> bool:
    if raw is None:
        return False
    try:
        expiry = datetime.fromisoformat(raw)
        if expiry.tzinfo is None:  # SQLite datetime('now') is UTC.
            expiry = expiry.replace(tzinfo=timezone.utc)
        return expiry <= datetime.now(timezone.utc)
    except (TypeError, ValueError, OverflowError):
        return True


def _json(raw: str | None):
    try:
        return json.loads(raw) if raw else None
    except (ValueError, TypeError, RecursionError):
        return None


def _resolve(kind: str, owner: str, ref: str, metadata: dict):
    builder = _BUILDERS.get(kind)
    if builder is None:
        return None
    if not owner:
        return builder('', ref) if kind in _PUBLIC else None
    if kind in _REFERENCE_TABLES or kind == 'mock_paper':
        target = _reference(kind, ref)
        if target is None and metadata.get('exact'):
            return None
        if target is not None and target['user_id'] != owner:
            return None
    return builder(owner, ref)


@router.get('/share/{slug}')
def get_share(slug: str) -> dict:
    link = fetch_one('''SELECT id, slug, share_type, ref_id, owner_id, title, metadata, expires_at,
                               COALESCE(views, 0) AS views FROM share_links WHERE slug=?''', [slug])
    if link is None or _expired(link['expires_at']):
        raise HTTPException(404, f"share '{slug}' not found")
    result = {key: link[key] for key in ('slug', 'share_type', 'ref_id', 'owner_id', 'views')}
    try:
        # Return the value before this increment even for concurrent readers.
        updated = execute('''UPDATE share_links SET views=COALESCE(views, 0)+1
                             WHERE id=? RETURNING views - 1''', [link['id']])
        if updated.rows:
            result['views'] = updated.rows[0][0]
    except Exception:
        logger.warning('Share view update failed', exc_info=True)

    if title := (link['title'] or '').strip():
        result['title'] = title
    metadata = _json(link['metadata'])
    if not isinstance(metadata, dict):
        metadata = {}
    # Old Rust links had no authenticated publisher. Keep the URL readable,
    # but never infer permission to publish private data from owner_id alone.
    owner = link['owner_id'] if metadata.get('publisher_id') == link['owner_id'] else None
    if owner:
        try:
            user = fetch_one('SELECT name FROM users WHERE id=?', [owner])
            if user and (name := (user['name'] or '').strip()):
                result['owner_name'] = name
        except Exception:
            logger.warning('Share owner lookup failed', exc_info=True)
    try:
        payload = _resolve(link['share_type'], owner or '', link['ref_id'], metadata)
        if payload is not None:
            result['payload'] = payload
    except Exception:
        # An unavailable optional module must not break an otherwise valid URL.
        logger.warning('Could not resolve %s share', link['share_type'], exc_info=True)
    return result


# A topic belongs to a user through its syllabus and course, not through the
# question or Viva session pointing at it.
_OWNED_TOPICS = '''SELECT t.id, t.name FROM topics t JOIN syllabi s ON s.id=t.syllabus_id
                   JOIN courses c ON c.id=s.course_id WHERE c.user_id=?'''


def _paper(owner: str, ref: str) -> dict | None:
    paper = fetch_one('''SELECT p.id AS paper_id, p.title, COALESCE(p.year, 0) AS year,
                                COALESCE(p.exam_type, '') AS exam_type, COALESCE(p.total_marks, 0) AS total_marks,
                                c.name AS course_name, c.code AS course_code
                         FROM pyq_papers p JOIN courses c ON c.id=p.course_id
                         WHERE c.user_id=? AND (p.id=? OR c.id=?)
                         ORDER BY (p.id=?) DESC, p.year DESC, p.rowid DESC LIMIT 1''', [owner, ref, ref, ref])
    if paper:
        paper['questions'] = records(f'''SELECT q.question_text, COALESCE(q.marks, 0) AS marks,
                                                COALESCE(q.year_seen, 0) AS year_seen, COALESCE(t.name, '') AS topic_name
                                         FROM questions q LEFT JOIN ({_OWNED_TOPICS}) t ON t.id=q.topic_id
                                         WHERE q.pyq_paper_id=? ORDER BY q.marks DESC, q.rowid LIMIT 60''',
                                     [owner, paper['paper_id']])
    return paper


def _gap(owner: str, ref: str):
    row = fetch_one('''SELECT id, course_name, report_json, created_at FROM gap_snapshots
                       WHERE user_id=? ORDER BY (id=?) DESC, created_at DESC, rowid DESC LIMIT 1''', [owner, ref])
    if not row:
        return None
    report = _json(row['report_json'])
    if isinstance(report, dict):
        report.update(report_id=row['id'], created_at=row['created_at'])
        if row['course_name']:
            report.setdefault('course_name', row['course_name'])
    return report


def _streak(owner: str, _ref: str) -> dict | None:
    return fetch_one('''SELECT COALESCE(current_streak, 0) AS current_streak, COALESCE(best_streak, 0) AS best_streak,
                               COALESCE(xp, 0) AS xp, COALESCE(level, 0) AS level,
                               NULLIF(substr(last_activity_at, 1, 10), '') AS last_activity_date
                        FROM streaks WHERE user_id=? LIMIT 1''', [owner])


def _resume(owner: str, ref: str) -> dict | None:
    row = fetch_one('''SELECT r.id AS resume_id, r.title, COALESCE(r.version, 1) AS version, r.created_at, d.content
                       FROM resumes r JOIN resume_docs d ON d.resume_id=r.id WHERE r.id=? AND r.user_id=?''',
                    [ref, owner])
    if not row:
        return None
    row['content'] = _json(row['content'])
    return row if row['content'] is not None else None


def _strings(raw: str | None) -> list[str] | None:
    values = _json(raw)
    if isinstance(values, list) and all(isinstance(value, str) for value in values):
        return values
    return None


def _portfolio(owner: str, ref: str) -> dict | None:
    resume = _resume(owner, ref)
    if resume and isinstance(resume['content'], dict):
        content = resume['content']
        defaults = {'name': '', 'branch': '', 'year': 0, 'skills': [], 'projects': [], 'links': [], 'ats_score': 0}
        return {'source': 'resume', **{key: content.get(key, default) for key, default in defaults.items()}}
    profile = fetch_one('''SELECT name, COALESCE(branch, '') AS branch, COALESCE(year, 0) AS year,
                                  COALESCE(skills, '') AS skills, COALESCE(links, '') AS links
                           FROM users WHERE id=?''', [owner])
    if profile:
        links = _strings(profile['links'])
        if links is None:
            links = profile['links'].split(',')
        profile['links'] = [link.strip() for link in links if link.strip()]
        profile['skills'] = [skill.strip() for skill in profile['skills'].split(',') if skill.strip()]
        profile.update(source='profile', projects=[])
    return profile


_OPPORTUNITY_FIELDS = '''o.title, COALESCE(o.description, '') AS description,
                         COALESCE(o.opportunity_type, '') AS opportunity_type, COALESCE(o.source_url, '') AS source_url,
                         COALESCE(o.deadline, '') AS deadline, COALESCE(o.min_cgpa, 0.0) AS min_cgpa,
                         COALESCE(o.eligible_branches, '') AS eligible_branches,
                         COALESCE(o.eligible_years, '') AS eligible_years'''


def _opportunities(owner: str, _ref: str) -> dict | None:
    items = records(f'''SELECT {_OPPORTUNITY_FIELDS}, COALESCE(m.match_score, 0.0) AS match_score
                        FROM opp_matches m JOIN opportunities o ON o.id=m.opportunity_id
                        WHERE m.user_id=? ORDER BY m.match_score DESC, o.deadline LIMIT 12''', [owner])
    if not items:
        items = records(f'''SELECT {_OPPORTUNITY_FIELDS}, 0.0 AS match_score
                            FROM opportunities o ORDER BY o.deadline, o.rowid LIMIT 8''')
    return {'opportunities': items} if items else None


def _campus(owner: str, _ref: str) -> dict:
    name = None
    if owner:
        row = fetch_one('SELECT name FROM campus_maps WHERE user_id=? ORDER BY rowid DESC LIMIT 1', [owner])
        if row:
            name = (row['name'] or '').strip() or None
    return catalog_json() | {'map_name': name}


def _guessr(owner: str, _ref: str) -> dict | None:
    stats = player_stats(owner)
    return stats if stats['rounds'] else None


def _sprint(owner: str, ref: str) -> dict | None:
    sprint = fetch_one('''SELECT id, challenge_name, COALESCE(day_completed, 0) AS day_completed,
                                 COALESCE(total_days, 0) AS total_days, COALESCE(project_url, '') AS project_url,
                                 is_completed, NULLIF(completed_at, '') AS completed_at, created_at
                          FROM sprints WHERE id=? AND user_id=?''', [ref, owner])
    if sprint:
        sprint['is_completed'] = bool(sprint['is_completed'])
        sprint['logs'] = records('''SELECT day, note, project_url, logged_at FROM sprint_logs
                                    WHERE sprint_id=? ORDER BY day, rowid LIMIT 14''', [ref])
    return sprint


_GRADES = ((90, 'A+'), (85, 'A'), (80, 'A-'), (75, 'B+'), (70, 'B'), (65, 'B-'),
           (60, 'C+'), (55, 'C'), (50, 'C-'), (40, 'D'))


def _viva(owner: str, ref: str) -> dict | None:
    row = fetch_one(f'''SELECT COALESCE(v.mode, '') AS mode, COALESCE(v.score, 0.0) AS score,
                               v.feedback, v.created_at, t.name AS topic_name
                        FROM viva_sessions v LEFT JOIN ({_OWNED_TOPICS}) t ON t.id=v.topic_id
                        WHERE v.id=? AND v.user_id=?''', [owner, ref, owner])
    if not row:
        return None
    feedback = _json(row.pop('feedback'))
    row['graded'] = feedback is not None
    details = feedback if isinstance(feedback, dict) else {}
    topic = details.get('topic_name')
    row['topic_name'] = topic if isinstance(topic, str) and topic else row['topic_name'] or 'Viva session'
    row['results'] = details.get('results', [])
    row['letter_grade'] = next((grade for threshold, grade in _GRADES if row['score'] >= threshold), 'F')
    return row


def _toast(owner: str, ref: str) -> dict | None:
    row = fetch_one('''SELECT s.title, COALESCE(s.filler_word_count, 0) AS filler_word_count,
                              COALESCE(s.wpm, 0.0) AS wpm, s.created_at, COALESCE(m.word_count, 0) AS word_count,
                              COALESCE(m.duration_seconds, 0.0) AS duration_seconds,
                              COALESCE(m.toast_score, 0.0) AS toast_score, m.filler_breakdown
                       FROM speaking_sessions s LEFT JOIN toast_metrics m ON m.session_id=s.id AND m.user_id=s.user_id
                       WHERE s.id=? AND s.user_id=?''', [ref, owner])
    if row:
        breakdown = _json(row['filler_breakdown'])
        row['filler_breakdown'] = breakdown if isinstance(breakdown, dict) else {}
    return row


# Use the local catalog without loading any question-generation providers.
_TRACK_TITLES = {key: entry[0] for key, entry in TRACKS.items()}
_QUEST_TITLES = {entry[0]: entry[3] for entry in SEEDS}
_XP_PER_LEVEL = 30


def _quest(owner: str, _ref: str) -> dict | None:
    tracks = records('''SELECT track_name, COALESCE(current_level, 1) AS current_level, COALESCE(xp, 0) AS xp
                        FROM quest_tracks WHERE user_id=? ORDER BY rowid''', [owner])
    for track in tracks:
        name = track['track_name']
        track['title'] = _TRACK_TITLES.get(name, name)
        track['xp_to_next_level'] = _XP_PER_LEVEL - track['xp'] % _XP_PER_LEVEL
    completed = records('''SELECT quest_id, track, xp, completed_at FROM quest_completions WHERE user_id=?
                           ORDER BY completed_at DESC, rowid DESC LIMIT 20''', [owner])
    for item in completed:
        item['title'] = _QUEST_TITLES.get(item['quest_id'], item['quest_id'])
        item['track_title'] = _TRACK_TITLES.get(item['track'], item['track'])
    if not tracks and not completed:
        return None
    return {'tracks': tracks, 'completed': completed, 'total_xp': sum(item['xp'] for item in completed)}


_BENEFITS = {
    'GitHub Student Developer Pack': 'Free GitHub Pro, Copilot, domain names, cloud credits and 100+ dev tools.',
    'JetBrains All Products Pack': "IntelliJ IDEA, PyCharm, WebStorm and all JetBrains IDEs free while you're a student.",
    'Figma Education Plan': 'Figma Professional features free for students and educators.',
    'Notion Plus for Education': 'Notion Plus plan with unlimited blocks and AI, free with a college email.',
    'Azure for Students': '$100 in Azure credits plus free developer services, no credit card needed.',
    'Canva Education': 'Canva Pro classroom features free for students — posters, decks and resumes.',
    'Autodesk Education Community': 'Free one-year access to AutoCAD, Fusion 360, Maya and other design tools.',
}


def _passes(owner: str, _ref: str) -> dict | None:
    passes = records('''SELECT benefit_name, COALESCE(provider, '') AS provider, COALESCE(claim_url, '') AS claim_url,
                               is_claimed, NULLIF(claimed_at, '') AS claimed_at
                        FROM passes WHERE user_id=? ORDER BY rowid LIMIT 30''', [owner])
    if not passes:
        return None
    for item in passes:
        item['description'] = _BENEFITS.get(item['benefit_name'], '')
        item['is_claimed'] = bool(item['is_claimed'])
    return {'passes': passes, 'total': len(passes), 'claimed_count': sum(item['is_claimed'] for item in passes)}


def _gig(owner: str, ref: str) -> dict | None:
    profile = fetch_one('''SELECT id AS profile_id, skill, packages, COALESCE(pricing, '') AS pricing, created_at
                           FROM gig_profiles WHERE user_id=?
                           ORDER BY (id=?) DESC, created_at DESC, rowid DESC LIMIT 1''', [owner, ref])
    if profile:
        profile['packages'] = _strings(profile['packages']) or []
    return profile


def _calendar(_owner: str, _ref: str) -> dict | None:
    fields = ('club_name', 'title', 'description', 'starts_at', 'ends_at', 'location')
    events = [{key: event[key] for key in fields} for event in public_events(12)]
    return {'events': events} if events else None


def _portal(owner: str, _ref: str) -> dict | None:
    return fetch_one('''SELECT a.portal_name, COALESCE(a.sync_status, '') AS sync_status,
                               NULLIF(a.last_sync_at, '') AS last_sync_at,
                               (SELECT COUNT(*) FROM portal_snapshots s WHERE s.portal_account_id=a.id) AS snapshots
                        FROM portal_accounts a WHERE a.user_id=? ORDER BY a.rowid LIMIT 1''', [owner])


_BUILDERS = {
    'mock_paper': _paper, 'gap_report': _gap, 'streak_card': _streak, 'resume': _resume,
    'portfolio': _portfolio, 'opp_list': _opportunities, 'campus_map': _campus, 'guessr_challenge': _guessr,
    'sprint_card': _sprint, 'viva_card': _viva, 'toast_card': _toast, 'quest_card': _quest,
    'pass_card': _passes, 'gig_card': _gig, 'cal_card': _calendar, 'portal_card': _portal,
}
