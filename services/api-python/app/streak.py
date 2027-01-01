"""UTC daily streaks and the shared learning XP balance."""

import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from math import floor
from threading import Lock
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException

from .auth import current_user
from .db import batch, execute, fetch_one, query

router = APIRouter()
logger = logging.getLogger(__name__)
FREEZE_COST = 100
PERKS = {
    'first_steps': ('First Steps', 1, 25),
    'dedicated': ('Dedicated', 3, 50),
    'consistent': ('Consistent', 7, 100),
    'warrior': ('Streak Warrior', 5, 150),
    'master': ('Streak Master', 10, 300),
    'legend': ('Streak Legend', 20, 500),
}
# The legacy table does not have a unique user_id. Serialize read/modify/write
# operations for the same student across FastAPI's synchronous worker threads.
_locks = [Lock() for _ in range(64)]


def _lock(user_id: str):
    return _locks[hash(user_id) % len(_locks)]


def today() -> date:
    return datetime.now(timezone.utc).date()


@dataclass
class _State:
    current: int = 0
    best: int = 0
    last: date | None = None
    xp: int = 0
    level: int = 1
    tokens: int = 0
    claimed: list[str] = field(default_factory=list)

    @property
    def multiplier(self) -> float:
        if 'consistent' in self.claimed:
            return 1.5
        return 1.25 if 'dedicated' in self.claimed else 1.0

    def earn(self, amount: int) -> bool:
        previous = self.level
        self.xp += amount
        self.level = max(self.level, self.xp // 100)
        return self.level > previous

    def perk(self, key: str) -> dict:
        title, level, xp = PERKS[key]
        return {'id': key, 'title': title, 'description': f'Reach level {level}.',
                'level_required': level, 'xp_reward': xp, 'claimed': key in self.claimed}


def _load(user_id: str) -> _State:
    row = fetch_one('''SELECT current_streak, best_streak, last_activity_at, xp, level,
                              freeze_tokens, claimed_perks FROM streaks WHERE user_id=? LIMIT 1''', [user_id])
    if not row:
        return _State()
    try:
        last = datetime.strptime((row['last_activity_at'] or '')[:10], '%Y-%m-%d').date()
    except ValueError:
        last = None
    return _State(row['current_streak'] or 0, row['best_streak'] or 0, last, row['xp'] or 0,
                  row['level'] or 1, row['freeze_tokens'] or 0,
                  [p for p in (row['claimed_perks'] or '').split(',') if p])


def _save(user_id: str, state: _State) -> None:
    values = [state.current, state.best, state.last.isoformat() if state.last else None,
              state.xp, state.level, state.tokens, ','.join(state.claimed), user_id]
    updated = execute('''UPDATE streaks SET current_streak=?, best_streak=?, last_activity_at=?,
                         xp=?, level=?, freeze_tokens=?, claimed_perks=? WHERE user_id=?''', values)
    if updated.rows_affected == 0:
        execute('''INSERT INTO streaks (current_streak,best_streak,last_activity_at,xp,level,
                   freeze_tokens,claimed_perks,user_id,id) VALUES (?,?,?,?,?,?,?,?,?)''',
                [*values, str(uuid4())])


def award_xp(user_id: str, amount: int) -> int:
    """Only cross-module rewards get perk multipliers, not claims or check-ins."""
    if amount <= 0:
        return 0
    with _lock(user_id):
        state = _load(user_id)
        state.earn(floor(amount * state.multiplier + 0.5))
        _save(user_id, state)
        return state.xp


def try_award_xp(user_id: str, amount: int) -> None:
    # The primary activity has already been committed and must not be retried.
    try:
        award_xp(user_id, amount)
    except Exception:
        logger.warning('Could not award learning XP', exc_info=True)


def _dates(user_id: str) -> list[str]:
    rows = query('SELECT checkin_date FROM streak_checkins WHERE user_id=? ORDER BY checkin_date', [user_id])
    return [r[0].strip() for r in rows if r[0] and r[0].strip()]


def _history(user_id: str, state: _State, checkin: date | None = None) -> list[str]:
    dates = _dates(user_id)
    missing = []
    if not dates and state.last:
        missing = [state.last - timedelta(days=n) for n in range(min(90, state.current))]
    if checkin and checkin not in missing:
        missing.append(checkin)
    if not missing:
        return dates
    try:
        batch([('INSERT OR IGNORE INTO streak_checkins (id,user_id,checkin_date) VALUES (?,?,?)',
                [str(uuid4()), user_id, d.isoformat()]) for d in missing])
    except Exception:
        logger.warning('Could not save check-in history', exc_info=True)
    return _dates(user_id)


def _status(state: _State, day: date, dates: list[str]) -> dict:
    return {
        'current_streak': state.current, 'best_streak': state.best,
        'active': state.last in (day, day - timedelta(days=1)),
        'xp': state.xp, 'level': state.level, 'xp_to_next_level': (state.level + 1) * 100 - state.xp,
        'last_activity_date': state.last.isoformat() if state.last else None,
        'freeze_tokens': state.tokens, 'xp_multiplier': state.multiplier,
        'perks': [state.perk(key) for key in PERKS], 'checkin_dates': dates,
    }


@router.get('/streak')
def get_streak(user_id: str = Depends(current_user)):
    with _lock(user_id):
        state = _load(user_id)
        return _status(state, today(), _history(user_id, state))


@router.post('/streak/checkin')
def checkin(user_id: str = Depends(current_user)):
    with _lock(user_id):
        state = _load(user_id)
        day = today()
        already = state.last == day
        broken = level_up = False
        if not already:
            consecutive = state.last == day - timedelta(days=1)
            broken = state.last is not None and not consecutive
            if broken and state.tokens > 0 and state.current > 0:
                state.tokens -= 1
                consecutive, broken = True, False
            state.current = state.current + 1 if consecutive else 1
            state.best = max(state.best, state.current)
            state.last = day
            level_up = state.earn(10)
            _save(user_id, state)
        return {
            'already_checked_in': already, 'streak_broken': broken, 'xp_gained': 0 if already else 10,
            'level_up': level_up, 'boss_fight_due': level_up and state.level % 5 == 0,
            'status': _status(state, day, _history(user_id, state, day)),
        }


@router.post('/streak/freeze')
def buy_freeze(user_id: str = Depends(current_user)):
    with _lock(user_id):
        state = _load(user_id)
        purchased = state.xp >= FREEZE_COST
        if purchased:
            state.xp -= FREEZE_COST
            state.tokens += 1
            _save(user_id, state)
            message = 'Streak Freeze purchased! It will automatically protect your streak if you miss a day.'
        else:
            message = f'Need {FREEZE_COST} XP to buy a Streak Freeze.'
        # Mobile and web use bought/xp; keep the original API keys as well.
        return {'purchased': purchased, 'bought': purchased, 'cost_xp': FREEZE_COST, 'xp': state.xp,
                'freeze_tokens': state.tokens, 'message': message,
                'status': _status(state, today(), _dates(user_id))}


@router.post('/streak/perks/{perk_id}')
def claim_perk(perk_id: str, user_id: str = Depends(current_user)):
    if perk_id not in PERKS:
        raise HTTPException(404, 'perk not found')
    with _lock(user_id):
        state = _load(user_id)
        _, required, reward = PERKS[perk_id]
        claimed = state.level >= required and perk_id not in state.claimed
        if claimed:
            state.claimed.append(perk_id)
            state.earn(reward)
            _save(user_id, state)
        return {'claimed': claimed, 'perk': state.perk(perk_id) if claimed else None,
                'xp_gained': reward if claimed else 0, 'status': _status(state, today(), _dates(user_id))}
