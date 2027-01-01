"""StudentPass benefit cards and per-student claims."""

from typing import NamedTuple
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from .auth import current_user
from .db import batch, execute, fetch_one, records

router = APIRouter()


class Benefit(NamedTuple):
    provider: str
    category: str
    claim_url: str
    description: str
    valid_months: int = 12


BENEFITS = {
    'GitHub Student Developer Pack': Benefit(
        'GitHub', 'Dev Tools', 'https://education.github.com/pack',
        'Free GitHub Pro, Copilot, domain names, cloud credits and 100+ dev tools.', 24),
    'JetBrains All Products Pack': Benefit(
        'JetBrains', 'Dev Tools', 'https://www.jetbrains.com/community/education/#students',
        "IntelliJ IDEA, PyCharm, WebStorm and all JetBrains IDEs free while you're a student."),
    'Figma Education Plan': Benefit(
        'Figma', 'Design', 'https://www.figma.com/education/',
        'Figma Professional features free for students and educators.', 24),
    'Notion Plus for Education': Benefit(
        'Notion', 'Productivity', 'https://www.notion.com/product/notion-for-education',
        'Notion Plus plan with unlimited blocks and AI, free with a college email.'),
    'Azure for Students': Benefit(
        'Microsoft', 'Cloud', 'https://azure.microsoft.com/en-us/free/students/',
        '$100 in Azure credits plus free developer services, no credit card needed.'),
    'Canva Education': Benefit(
        'Canva', 'Design', 'https://www.canva.com/education/',
        'Canva Pro classroom features free for students — posters, decks and resumes.'),
    'Autodesk Education Community': Benefit(
        'Autodesk', 'Design', 'https://www.autodesk.com/education/edu-software/overview',
        'Free one-year access to AutoCAD, Fusion 360, Maya and other design tools.'),
}
_COLUMNS = """id,benefit_name,COALESCE(provider,'') AS provider,COALESCE(claim_url,'') AS claim_url,
              is_claimed,claimed_at"""


class ClaimRequest(BaseModel):
    pass_id: str = ''


def describe(name: str) -> str:
    benefit = BENEFITS.get(name)
    return benefit.description if benefit else ''


def _card(row: dict, verified: bool) -> dict:
    benefit = BENEFITS.get(row['benefit_name'])
    return {**row, 'category': benefit.category if benefit else 'General',
            'description': describe(row['benefit_name']), 'valid_months': benefit.valid_months if benefit else 12,
            'verified': verified, 'is_claimed': bool(row['is_claimed']), 'claimed_at': row['claimed_at'] or None}


@router.get('/pass')
def list_passes(user_id: str = Depends(current_user)):
    rows = records(f'SELECT {_COLUMNS} FROM passes WHERE user_id=? ORDER BY rowid', [user_id])
    try:
        synced = fetch_one("SELECT 1 FROM portal_accounts WHERE user_id=? AND sync_status='synced' LIMIT 1", [user_id])
    except Exception:
        # Portal verification is optional; students can still access their cards.
        synced = None
    cards = [_card(row, synced is not None) for row in rows]
    return {'passes': cards, 'total': len(cards), 'claimed_count': sum(c['is_claimed'] for c in cards),
            'generated': bool(cards)}


@router.post('/pass/generate')
def generate_passes(user_id: str = Depends(current_user)):
    sql = '''INSERT INTO passes (id,user_id,benefit_name,provider,claim_url,is_claimed)
             SELECT ?,?,?,?,?,0 WHERE NOT EXISTS (SELECT 1 FROM passes WHERE user_id=? AND benefit_name=?)'''
    batch([(sql, [str(uuid4()), user_id, name, b.provider, b.claim_url, user_id, name])
           for name, b in BENEFITS.items()])
    return list_passes(user_id)


@router.post('/pass/claim')
def claim_pass(body: ClaimRequest, user_id: str = Depends(current_user)):
    if not 1 <= len(body.pass_id) <= 128:
        raise HTTPException(400, 'pass_id is required (max 128 characters)')
    pass_id = body.pass_id.strip()
    if not pass_id:
        raise HTTPException(400, 'pass_id is required')
    execute("UPDATE passes SET is_claimed=1, claimed_at=COALESCE(claimed_at,datetime('now')) WHERE id=? AND user_id=?",
            [pass_id, user_id])
    row = fetch_one(f'SELECT {_COLUMNS} FROM passes WHERE id=? AND user_id=?', [pass_id, user_id])
    if row is None:
        raise HTTPException(404, 'pass not found')
    return {'pass': _card(row, verified=True)}
