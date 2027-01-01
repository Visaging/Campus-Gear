"""Campus Guessr: deal an unseen photo, score a guess and rank players."""

from math import asin, cos, floor, radians, sin, sqrt
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .auth import current_user
from .db import batch, execute, fetch_one, records
from .streak import try_award_xp

router = APIRouter()

_PHOTOS = (
    ('gp-library', '📚', 30.7715193, 76.5694573,
     'Silence, tall shelves and exam-week queues in a quiet corner of campus.'),
    ('gp-cafeteria', '☕', 30.7712358, 76.5702397,
     'Snacks, coffee and quick bites between lectures — a busy hangout spot.'),
    ('gp-fountain', '⛲', 30.7697293, 76.5773718,
     'The green meetup plaza between the A and B academic blocks.'),
    ('gp-sports', '🏏', 30.7686843, 76.5689825,
     'Courts, grounds and evening matches on the west edge of campus.'),
    ('gp-sbi', '🏦', 30.7707072, 76.5764588,
     'The on-campus bank branch and ATM along the central walkway.'),
    ('gp-hostel', '🛏️', 30.76429, 76.57445,
     'Residence blocks on the south side of campus, beside another hostel.'),
    ('gp-gate1', '🚪', 30.7716519, 76.5797157,
     'The main campus entrance facing NH-05 where buses and autos line up.'),
    ('gp-academic', '🧪', 30.7697852, 76.5758372,
     'Science labs and lecture halls in the heart of campus.'),
)
_UPSERT = '''INSERT INTO guessr_photos (id, uploader_id, photo_path, latitude, longitude, hint)
             VALUES (?, NULL, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET photo_path=excluded.photo_path, latitude=excluded.latitude,
                                           longitude=excluded.longitude, hint=excluded.hint'''


class Round(BaseModel, strict=True):
    photo_id: str | None = None
    guess_lat: float | None = None
    guess_lng: float | None = None

    def check(self) -> None:
        errors = []
        if len(self.photo_id or '') > 128:
            errors.append('photo_id must be at most 128 characters')
        if self.guess_lat is not None and not -90 <= self.guess_lat <= 90:
            errors.append('guess_lat must be between -90 and 90')
        if self.guess_lng is not None and not -180 <= self.guess_lng <= 180:
            errors.append('guess_lng must be between -180 and 180')
        if errors:
            raise HTTPException(400, '; '.join(errors))


def _distance(lat: float, lng: float, target_lat: float, target_lng: float) -> float:
    a = sin(radians(target_lat - lat) / 2) ** 2
    a += cos(radians(lat)) * cos(radians(target_lat)) * sin(radians(target_lng - lng) / 2) ** 2
    return 2 * 6_371_000 * asin(sqrt(min(1.0, a)))


def _score(meters: float) -> tuple[int, str]:
    if meters <= 50:
        return 1000, 'Bullseye! You know this campus inside out.'
    if meters <= 150:
        return 800, 'So close! You can practically see it.'
    if meters <= 350:
        return 600, 'Not bad — right part of campus.'
    if meters <= 700:
        return 400, 'Warm... but not quite.'
    if meters <= 1200:
        return 200, 'Way off — explore that corner on foot.'
    return 100, 'Did you even go to class? Try again!'


@router.post('/guessr/round')
def play_round(body: Round, user_id: str = Depends(current_user)) -> dict:
    body.check()
    batch([(_UPSERT, list(photo)) for photo in _PHOTOS])
    lat, lng = body.guess_lat, body.guess_lng
    if lat is None or lng is None:
        # Played photos sort last; once all have been played, choose randomly again.
        photo = fetch_one('''SELECT id, hint, photo_path AS emoji FROM guessr_photos
                             ORDER BY id IN (SELECT photo_id FROM guessr_rounds WHERE user_id=?),
                                      RANDOM() LIMIT 1''', [user_id])
        if photo is None:
            raise HTTPException(500, 'guessr photo catalog empty')
        return {'photo': photo, 'result': None}

    photo_id = (body.photo_id or '').strip()
    if not photo_id:
        raise HTTPException(400, 'photo_id is required to submit a guess')
    target = fetch_one('SELECT hint, photo_path, latitude, longitude FROM guessr_photos WHERE id=?', [photo_id])
    if target is None:
        raise HTTPException(404, 'photo not found')
    meters = _distance(lat, lng, target['latitude'], target['longitude'])
    score, message = _score(meters)
    rounded = floor(meters * 10 + 0.5) / 10
    execute('''INSERT INTO guessr_rounds
               (id, user_id, photo_id, user_latitude, user_longitude, distance_meters, score)
               VALUES (?, ?, ?, ?, ?, ?, ?)''', [str(uuid4()), user_id, photo_id, lat, lng, rounded, score])
    try_award_xp(user_id, max(score // 200, 5))
    return {'photo': None, 'result': {
        'photo_id': photo_id, 'hint': target['hint'] or '', 'emoji': target['photo_path'],
        'correct': {'lat': target['latitude'], 'lng': target['longitude']},
        'guess': {'lat': lat, 'lng': lng}, 'distance_meters': rounded, 'score': score, 'message': message,
    }}


def player_stats(user_id: str) -> dict:
    stats = fetch_one('''SELECT COALESCE(SUM(score), 0) AS total_score, COUNT(*) AS rounds,
                                COALESCE(MAX(score), 0) AS best_score,
                                COALESCE(MIN(distance_meters), 0) AS best_distance_meters
                         FROM guessr_rounds WHERE user_id=?''', [user_id])
    assert stats is not None  # Aggregate without GROUP BY always yields a row.
    stats['rank'] = None
    if stats['rounds']:
        rank = fetch_one('''SELECT COUNT(*) + 1 AS rank FROM (
                                SELECT user_id FROM guessr_rounds GROUP BY user_id HAVING SUM(score) > ?
                            )''', [stats['total_score']])
        assert rank is not None
        stats['rank'] = rank['rank']
    return stats


@router.get('/guessr/leaderboard')
def leaderboard(user_id: str = Depends(current_user)) -> dict:
    leaders = records('''SELECT r.user_id, COALESCE(NULLIF(u.name, ''), 'Student') AS name,
                                SUM(r.score) AS total_score, COUNT(*) AS rounds, MAX(r.score) AS best_score
                         FROM guessr_rounds r LEFT JOIN users u ON u.id=r.user_id
                         GROUP BY r.user_id ORDER BY total_score DESC, rounds ASC LIMIT 10''')
    me = player_stats(user_id)
    del me['best_distance_meters']
    return {'leaderboard': leaders, 'me': me}
