"""GigStart profiles, idea discovery and pricing."""

import json
from math import floor
from time import time_ns
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictBool, StrictFloat, StrictInt

from .ai import generate_json
from .auth import current_user
from .db import execute, fetch_one, records
from .gig_data import IDEAS

router = APIRouter()


class EstimateRequest(BaseModel):
    hours: StrictFloat
    level: str | None = None
    rush: StrictBool | None = None


class GigProfileRequest(BaseModel):
    skill: str = ''
    packages: list[str] | None = None
    pricing: str | None = None


class BookmarkRequest(BaseModel):
    profile_id: str


class GigIdeasRequest(BaseModel):
    skills: str = ''
    count: StrictInt | None = None


@router.post('/gig/estimate')
def estimate(body: EstimateRequest):
    hours = min(200.0, max(0.5, body.hours))
    level = (body.level or '').lower()
    rate = {'advanced': 650, 'senior': 650, 'intermediate': 400, 'mid': 400}.get(level, 220)
    # Rust rounds half rupees up for these positive prices, not to even.
    mid = floor(hours * rate * (1.35 if body.rush else 1.0) + 0.5)
    note = ('Includes +35% rush delivery premium.' if body.rush else
            'Standard student-market estimate for campus/remote clients.')
    return {'low_inr': floor(mid * 0.8 + 0.5), 'mid_inr': mid, 'high_inr': floor(mid * 1.3 + 0.5), 'note': note}


def _packages(raw: str) -> list[str]:
    try:
        values = json.loads(raw or '[]')
    except ValueError:
        return []
    return values if isinstance(values, list) and all(isinstance(v, str) for v in values) else []


@router.get('/gigs')
def list_gigs(category: str = '', q: str = '', shuffle: bool = False, user_id: str = Depends(current_user)):
    profiles = records('''SELECT id,skill,packages,pricing,is_bookmarked,created_at FROM gig_profiles
                          WHERE user_id=? ORDER BY is_bookmarked DESC,created_at DESC,rowid DESC LIMIT 30''', [user_id])
    for profile in profiles:
        profile['packages'] = _packages(profile['packages'])
        profile['pricing'] = profile['pricing'] or ''
        profile['is_bookmarked'] = bool(profile['is_bookmarked'])

    category = category.strip().lower()
    q = q.strip().lower()
    ideas = []
    for idea in IDEAS:
        if category not in ('', 'all', idea['category'].lower()):
            continue
        if q in ' '.join([idea['title'], idea['category'], *idea['platforms']]).lower():
            ideas.append(idea)
    if shuffle and len(ideas) > 1:
        offset = (time_ns() % 1_000_000_000) % len(ideas)
        ideas = ideas[offset:] + ideas[:offset]
    return {'profiles': profiles, 'ideas': ideas}


@router.post('/gig/profile')
def create_profile(body: GigProfileRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(body.skill) <= 120:
        raise HTTPException(400, 'skill is required (max 120 characters)')
    if len(body.packages or []) > 20:
        raise HTTPException(400, 'packages must have at most 20 entries')
    if len(body.pricing or '') > 200:
        raise HTTPException(400, 'pricing must be at most 200 characters')
    skill = body.skill.strip()
    if not skill:
        raise HTTPException(400, 'skill is required')
    packages = [p.strip() for p in body.packages or [] if p.strip()][:10]
    pricing = (body.pricing or '').strip()
    profile_id = str(uuid4())
    execute('INSERT INTO gig_profiles (id,user_id,skill,packages,pricing) VALUES (?,?,?,?,?)',
            [profile_id, user_id, skill, json.dumps(packages, ensure_ascii=False), pricing])
    row = fetch_one('SELECT created_at FROM gig_profiles WHERE id=? AND user_id=?', [profile_id, user_id])
    return {'profile': {'id': profile_id, 'skill': skill, 'packages': packages, 'pricing': pricing,
                        'is_bookmarked': False, 'created_at': row['created_at'] if row else ''}}


@router.post('/gig/bookmark')
def toggle_bookmark(body: BookmarkRequest, user_id: str = Depends(current_user)):
    profile_id = body.profile_id.strip()
    if not profile_id:
        raise HTTPException(400, 'profile_id is required')
    result = execute('''UPDATE gig_profiles SET is_bookmarked=NOT COALESCE(is_bookmarked,0)
                        WHERE id=? AND user_id=? RETURNING is_bookmarked''', [profile_id, user_id])
    if not result.rows:
        raise HTTPException(404, 'gig profile not found')
    return {'profile_id': profile_id, 'is_bookmarked': bool(result.rows[0][0])}


def _idea_array(result) -> list:
    if isinstance(result, list):
        return result
    if isinstance(result, dict):
        for key in ('ideas', 'items', 'quests', 'questions', 'data', 'results'):
            if isinstance(result.get(key), list):
                return result[key]
        return next((value for value in result.values() if isinstance(value, list)), [])
    return []


def _idea(item) -> dict:
    item = item if isinstance(item, dict) else {}
    defaults = {'title': 'Untitled Idea', 'category': 'Development', 'price_range': '₹500–1500'}
    idea = {k: item[k] if isinstance(item.get(k), str) else v for k, v in defaults.items()}
    for field in ('first_steps', 'platforms'):
        values = item.get(field)
        idea[field] = [s for s in values if isinstance(s, str)] if isinstance(values, list) else []
    return idea


@router.post('/gig/ideas/generate')
def generate_gig_ideas(body: GigIdeasRequest):
    if not 1 <= len(body.skills) <= 200:
        raise HTTPException(400, 'skills are required')
    count = body.count if body.count is not None else 5
    if not 1 <= count <= 10:
        raise HTTPException(400, 'count must be 1-10')
    result = generate_json(
        f'Generate {count} micro-gig ideas for a college student with these skills: "{body.skills.strip()}". '
        'Return ONLY a JSON object {"ideas": [...]} with each idea containing these keys: '
        '"title" (short, max 40 chars), "category" (one of: Writing, Tutoring, Design, Development, Data, Video, Photography), '
        '"price_range" (student-market INR range like "₹150–300 per review"), '
        '"first_steps" (array of 4 short actionable steps), "platforms" (array of 3 platforms where to find clients). '
        'Keep ideas practical, campus-friendly, and quick to start.'
    )
    return {'ideas': [_idea(item) for item in _idea_array(result)[:count]]}
