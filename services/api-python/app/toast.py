"""ToastTech: transcript analysis and the last 50 speaking sessions."""

import json
import math
import re
from collections import Counter
from itertools import pairwise
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictFloat

from .auth import current_user
from .db import batch, records

router = APIRouter()

SINGLE_FILLERS = frozenset('um umm ummm uh uhh uhhh er erm ah hmm like basically actually literally matlab'.split())
PHRASE_FILLERS = {'you know', 'i mean', 'sort of', 'kind of', 'you see'}


class RecordRequest(BaseModel):
    title: str | None = None
    duration_seconds: StrictFloat
    transcript: str = ''


def _round1(value: float) -> float:
    # All metrics are non-negative; Rust rounds half-way values away from zero.
    return math.floor(value * 10 + 0.5) / 10


def _fillers(tokens: list[str]) -> dict[str, int]:
    counts = Counter(word for word in tokens if word in SINGLE_FILLERS)
    for first, second in pairwise(tokens):
        phrase = f'{first} {second}'
        if phrase in PHRASE_FILLERS:
            counts[phrase] += 1
    return dict(sorted(counts.items()))


def _tips(wpm: float, pauses: float, breakdown: dict[str, int]) -> list[str]:
    if wpm < 100:
        pace = f'Pace is slow ({wpm:.0f} wpm) — aim for 120-160 wpm.'
    elif wpm > 180:
        pace = f'Pace is rushed ({wpm:.0f} wpm) — slow down to 120-160 wpm.'
    elif wpm < 120:
        pace = f'Slightly slow ({wpm:.0f} wpm) — a bit more energy gets you into 120-160.'
    elif wpm > 160:
        pace = f'Slightly fast ({wpm:.0f} wpm) — pause at key points to land in 120-160.'
    else:
        pace = f'Pace is on point ({wpm:.0f} wpm).'
    tips = [pace]
    if pauses >= 8:
        tips.append(f'Estimated ~{pauses:.1f}s of pauses — tighten long gaps with brief transition phrases.')
    if breakdown:
        top = max(breakdown, key=lambda word: (breakdown[word], word))
        tips.append(f"{sum(breakdown.values())} filler occurrence(s) — biggest culprit: '{top}'. Try a silent pause instead.")
    else:
        tips.append('No filler words detected — clean delivery!')
    return tips


@router.post('/toast/record')
def record(req: RecordRequest, user_id: str = Depends(current_user)):
    if len(req.title or '') > 200:
        raise HTTPException(400, 'title must be at most 200 characters')
    duration = req.duration_seconds
    if not 0 < duration <= 86400:
        raise HTTPException(400, 'duration_seconds must be greater than 0')
    invalid_text = 'transcript is required and must contain at least one word'
    if not 1 <= len(req.transcript) <= 100000:
        raise HTTPException(400, invalid_text)
    tokens = [word.lower() for word in re.findall(r'[^\W_]+', req.transcript)]
    if not tokens:
        raise HTTPException(400, invalid_text)

    title = (req.title or '').strip() or 'Untitled speech'
    count = len(tokens)
    minutes = duration / 60
    if not minutes or not math.isfinite(count / minutes * 10):
        raise HTTPException(400, 'duration_seconds must be greater than 0')
    wpm = _round1(count / minutes)
    breakdown = _fillers(tokens)
    fillers = sum(breakdown.values())
    rate = fillers / count
    pace_score = wpm / 120 if wpm < 120 else 160 / wpm if wpm > 160 else 1.0
    score = _round1(50 * pace_score + 50 * max(0, 1 - rate / 0.20))
    pauses = _round1(max(0, duration - count / 165 * 60))
    session_id = str(uuid4())
    batch([
        ('''INSERT INTO speaking_sessions (id,user_id,title,filler_word_count,wpm,pause_map,audio_path)
            VALUES (?,?,?,?,?,'[]','')''', [session_id, user_id, title, fillers, wpm]),
        ('''INSERT INTO toast_metrics (session_id,user_id,word_count,duration_seconds,toast_score,filler_breakdown)
            VALUES (?,?,?,?,?,?)''', [session_id, user_id, count, duration, score, json.dumps(breakdown)]),
    ])
    return {'session_id': session_id, 'title': title, 'word_count': count, 'duration_seconds': duration,
            'wpm': wpm, 'filler_word_count': fillers, 'filler_rate_pct': _round1(rate * 100),
            'filler_breakdown': breakdown, 'toast_score': score, 'pause_estimate_sec': pauses,
            'tips': _tips(wpm, pauses, breakdown)}


@router.get('/toast/metrics')
def metrics(user_id: str = Depends(current_user)):
    sessions = records('''SELECT s.id,s.title,s.filler_word_count,s.wpm,s.created_at,m.toast_score,
                                 m.word_count,m.duration_seconds,m.filler_breakdown
                          FROM speaking_sessions s JOIN toast_metrics m ON m.session_id=s.id AND m.user_id=s.user_id
                          WHERE s.user_id=? ORDER BY s.created_at DESC,s.rowid DESC LIMIT 50''', [user_id])
    total_seconds = 0.0
    for session in sessions:
        words = session['word_count'] = max(0, session['word_count'])
        session['filler_rate_pct'] = _round1(session['filler_word_count'] / words * 100) if words else 0.0
        total_seconds += session['duration_seconds']
        session['duration_seconds'] = _round1(session['duration_seconds'])
        try:
            session['filler_breakdown'] = json.loads(session['filler_breakdown'])
        except (ValueError, TypeError):
            session['filler_breakdown'] = {}
    count = len(sessions)
    return {'sessions_count': count, 'sessions': sessions,
            'avg_wpm': _round1(sum(s['wpm'] for s in sessions) / count) if count else 0.0,
            'avg_filler_rate_pct': _round1(sum(s['filler_rate_pct'] for s in sessions) / count) if count else 0.0,
            'best_toast_score': _round1(max((s['toast_score'] for s in sessions), default=0.0)),
            'total_speaking_seconds': _round1(total_seconds)}
