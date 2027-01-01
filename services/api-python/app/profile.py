"""Student academic profile."""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, StrictFloat, StrictInt

from .auth import current_user
from .db import execute, fetch_one

router = APIRouter()


class UpdateProfile(BaseModel):
    branch: str | None = None
    year: StrictInt | None = None
    semester: StrictInt | None = None
    cgpa: StrictFloat | None = None
    skills: str | None = None


@router.get('/profile')
def get_profile(user_id: str = Depends(current_user)):
    row = fetch_one('SELECT name,email,branch,year,semester,cgpa,skills FROM users WHERE id=?', [user_id])
    if row is None:
        raise HTTPException(404, 'user not found')
    return {'profile': {
        'name': row['name'] or '', 'email': row['email'] or '', 'branch': row['branch'] or '',
        'year': row['year'] or 0, 'semester': row['semester'] or 0, 'cgpa': row['cgpa'] or 0.0,
        'skills': row['skills'] or '',
    }}


@router.post('/profile')
def update_profile(body: UpdateProfile, user_id: str = Depends(current_user)):
    if len(body.branch or '') > 60:
        raise HTTPException(400, 'branch must be at most 60 characters')
    if body.year is not None and not 0 <= body.year <= 6:
        raise HTTPException(400, 'year must be between 0 and 6')
    if body.semester is not None and not 0 <= body.semester <= 12:
        raise HTTPException(400, 'semester must be between 0 and 12')
    if body.cgpa is not None and not 0 <= body.cgpa <= 10:
        raise HTTPException(400, 'cgpa must be between 0 and 10')
    if len(body.skills or '') > 1000:
        raise HTTPException(400, 'skills must be at most 1000 characters')

    execute("""UPDATE users SET branch=COALESCE(?,branch), year=COALESCE(?,year),
               semester=COALESCE(?,semester), cgpa=COALESCE(?,cgpa), skills=COALESCE(?,skills),
               updated_at=datetime('now') WHERE id=?""",
            [body.branch.strip() if body.branch is not None else None, body.year, body.semester,
             body.cgpa, body.skills.strip() if body.skills is not None else None, user_id])
    return get_profile(user_id)
