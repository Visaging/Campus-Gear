"""BuildSprint discovery, day logs and completion rewards."""

from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictInt

from . import config
from .ai import generate_json
from .auth import current_user
from .db import batch, execute, fetch_one, records
from .opportunity_data import student_fingerprint
from .sprint_data import CHALLENGES
from .streak import try_award_xp

router = APIRouter()


class JoinRequest(BaseModel):
    challenge_name: str = ''
    total_days: StrictInt | None = None


class LogDayRequest(BaseModel):
    sprint_id: str = ''
    note: str | None = None
    project_url: str | None = None


class SprintChallengeRequest(BaseModel):
    skills: str = ''
    count: StrictInt | None = None


def _resource(category: str, name: str) -> str:
    if category in ('DevOps', 'Tools', 'Systems'):
        return 'https://roadmap.sh'
    if category == 'Security':
        return 'https://tryhackme.com'
    query = name.replace(' ', '+')
    if category == 'Web':
        query += '+playlist+full+course'
    elif category == 'DSA':
        query = 'striver+a2z+dsa+playlist'
    elif category in ('Data', 'AI/ML'):
        query += '+tutorial'
    return 'https://www.youtube.com/results?search_query=' + query


_CATALOG = [{**c, 'resource_url': _resource(c['category'], c['name'])} for c in CHALLENGES]
_SPRINTS = '''SELECT id,challenge_name,COALESCE(day_completed,0) AS day_completed,
                     COALESCE(total_days,30) AS total_days,COALESCE(project_url,'') AS project_url,
                     is_completed,completed_at,created_at FROM sprints WHERE user_id=?'''


def _attach_logs(sprints: list[dict]) -> None:
    if not sprints:
        return
    by_id = {s['id']: s for s in sprints}
    for sprint in sprints:
        sprint['is_completed'] = bool(sprint['is_completed'])
        sprint['completed_at'] = sprint['completed_at'] or None
        sprint['logs'] = []
    # Fetch the newest 40 logs per owned sprint in a single database round trip.
    placeholders = ','.join('?' for _ in by_id)
    logs = records(f'''SELECT sprint_id,id,day,note,project_url,proof_hash,logged_at FROM (
                        SELECT *, ROW_NUMBER() OVER (PARTITION BY sprint_id ORDER BY day DESC,rowid DESC) AS position
                        FROM sprint_logs WHERE sprint_id IN ({placeholders}))
                       WHERE position<=40 ORDER BY sprint_id,position''', list(by_id))
    for log in logs:
        sprint_id = log.pop('sprint_id')
        for key in ('note', 'project_url', 'proof_hash'):
            log[key] = log[key] or ''
        by_id[sprint_id]['logs'].append(log)


def _reload(sprint_id: str, user_id: str) -> dict:
    sprint = fetch_one(_SPRINTS + ' AND id=?', [user_id, sprint_id])
    if sprint is None:
        raise HTTPException(500, 'failed to reload sprint')
    _attach_logs([sprint])
    return sprint


@router.get('/sprints')
def list_sprints(user_id: str = Depends(current_user)):
    sprints = records(_SPRINTS + ' ORDER BY created_at DESC,rowid DESC LIMIT 20', [user_id])
    _attach_logs(sprints)
    return {'sprints': sprints, 'challenges': _CATALOG}


@router.post('/sprint/join')
def join(body: JoinRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(body.challenge_name) <= 100:
        raise HTTPException(400, 'challenge_name is required (max 100 characters)')
    name = body.challenge_name.strip()
    if not name:
        raise HTTPException(400, 'challenge_name is required')
    days = 30 if body.total_days is None else min(120, max(7, body.total_days))
    sprint_id = str(uuid4())
    execute('''INSERT INTO sprints (id,user_id,challenge_name,day_completed,total_days,project_url,is_completed)
               VALUES (?,?,?,0,?,'',0)''', [sprint_id, user_id, name, days])
    return {'sprint': _reload(sprint_id, user_id)}


def _feedback(note: str, url: str) -> str:
    words = len(note.split())
    if url.strip():
        if words >= 20:
            return 'Strong verified log — clear reflection plus a proof link.'
        if words >= 10:
            return 'Solid progress log with proof link. Add one takeaway or blocker next time.'
        return 'Proof link recorded! Add a short note on what you built so your portfolio tells a story.'
    if words >= 15:
        return 'Good written reflection — attach a GitHub/demo URL for verified completion proof.'
    return 'Logged! Tip: include what you shipped + a repo/demo URL to earn stronger verification proof.'


@router.post('/sprint/day')
def log_day(body: LogDayRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(body.sprint_id) <= 128:
        raise HTTPException(400, 'sprint_id is required (max 128 characters)')
    if len(body.note or '') > 1000:
        raise HTTPException(400, 'note must be at most 1000 characters')
    if len(body.project_url or '') > 500:
        raise HTTPException(400, 'project_url must be at most 500 characters')
    sprint_id = body.sprint_id.strip()
    if not sprint_id:
        raise HTTPException(400, 'sprint_id is required')
    note = (body.note or '').strip()
    log_id = str(uuid4())
    # Match the observed day in the transaction. A competing request that already
    # advanced it must not create another log or receive XP for the same day.
    while True:
        row = fetch_one(_SPRINTS + ' AND id=?', [user_id, sprint_id])
        if row is None:
            raise HTTPException(404, 'sprint not found')
        if row['is_completed']:
            raise HTTPException(400, 'sprint already completed')
        day = row['day_completed'] + 1
        complete = day >= row['total_days']
        url = (body.project_url or '').strip() or row['project_url']
        proof = student_fingerprint(sprint_id, day, note, url)
        batch([
            ('''INSERT INTO sprint_logs (id,sprint_id,day,note,project_url,proof_hash)
                SELECT ?,id,?,?,?,? FROM sprints WHERE id=? AND user_id=?
                AND COALESCE(day_completed,0)=? AND COALESCE(is_completed,0)=0''',
             [log_id, day, note, url, proof, sprint_id, user_id, day - 1]),
            ('''UPDATE sprints SET day_completed=?,project_url=?,is_completed=?,
                completed_at=CASE WHEN ?=1 THEN datetime('now') ELSE completed_at END
                WHERE id=? AND user_id=? AND EXISTS (SELECT 1 FROM sprint_logs WHERE id=?)''',
             [day, url, int(complete), int(complete), sprint_id, user_id, log_id]),
        ])
        if fetch_one('SELECT id FROM sprint_logs WHERE id=?', [log_id]) is not None:
            break
    sprint = _reload(sprint_id, user_id)
    try_award_xp(user_id, 70 if complete else 20)
    return {'sprint': sprint, 'day_logged': day, 'just_completed': complete,
            'feedback': _feedback(note, url), 'proof_hash': proof}


def _ai_challenges(items) -> list[dict]:
    if not isinstance(items, list):
        return []
    challenges = []
    fields = ('name', 'description', 'level', 'category')
    for item in items:
        if not isinstance(item, dict) or not all(isinstance(item.get(k), str) for k in fields):
            continue
        days, skills = item.get('total_days'), item.get('skills')
        if type(days) is not int or not -(2**63) <= days < 2**63 or not isinstance(skills, list):
            continue
        challenges.append({**{k: item[k] for k in fields}, 'total_days': min(30, max(1, days)),
                           'skills': [s for s in skills if isinstance(s, str)]})
    return challenges


@router.post('/sprint/ai-challenges')
def generate_ai_challenges(body: SprintChallengeRequest):
    if not 1 <= len(body.skills) <= 2000:
        raise HTTPException(400, 'skills are required')
    count = 5 if body.count is None else body.count
    if not 1 <= count <= 20:
        raise HTTPException(400, 'count must be 1-20')
    result = generate_json(
        f'Generate {count} personalized coding/build sprint challenges for a student with skills: {body.skills.strip()}. '
        'Each challenge should have: name, description, total_days (7-30), level (beginner/intermediate/experienced/hacker), '
        'category (Web/Mobile/Programming/Career/Tools/Data/AI), and skills array. '
        'Return ONLY JSON: {"challenges": [{"name": "...", "description": "...", "total_days": 7, '
        '"level": "...", "category": "...", "skills": ["...", "..."]}]}'
    )
    if isinstance(result, dict):
        return {'challenges': _ai_challenges(result.get('challenges'))}
    if config.openrouter_api_key() or config.gemini_api_key():
        return {'challenges': []}
    return {'challenges': [{
        'name': 'AI unavailable',
        'description': 'Set OPENROUTER_API_KEY or GEMINI_API_KEY to get AI-generated sprint challenges.',
        'total_days': 0, 'level': 'beginner', 'category': 'General', 'skills': [],
    }]}
