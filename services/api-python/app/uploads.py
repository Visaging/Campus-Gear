"""Owner-scoped metadata queue. The OCR worker processes the stored URLs."""

from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AnyUrl, BaseModel, TypeAdapter, ValidationError

from .auth import current_user
from .db import execute, fetch_one, records

router = APIRouter()

_UPLOAD_TYPES = ('pyq_paper', 'syllabus')
_STATUSES = ('pending', 'processed', 'failed')
_FILE_URL = TypeAdapter(AnyUrl)
_SELECT = '''SELECT id, upload_type, course_name, title, year, file_name, file_url,
                    status, ocr_text, error, processed_at, created_at
             FROM file_uploads WHERE owner_id = ?'''


class CreateUpload(BaseModel, strict=True):
    upload_type: str
    course_name: str
    title: str = ''
    year: int = 0
    file_name: str = ''
    file_url: str

    def check(self) -> None:
        errors = []
        if not 1 <= len(self.upload_type) <= 32:
            errors.append('upload_type is required (pyq_paper or syllabus)')
        if not self.course_name.strip() or len(self.course_name) > 120:
            errors.append('course_name is required (max 120 characters)')
        if len(self.title) > 200:
            errors.append('title must be at most 200 characters')
        if not 0 <= self.year <= 2100:
            errors.append('year must be between 0 and 2100')
        if len(self.file_name) > 255:
            errors.append('file_name must be at most 255 characters')
        try:
            _FILE_URL.validate_python(self.file_url, strict=True)
        except ValidationError:
            errors.append('file_url must be a valid URL')
        if errors:
            raise HTTPException(400, '; '.join(errors))
        if self.upload_type not in _UPLOAD_TYPES:
            raise HTTPException(400, f"unknown upload_type '{self.upload_type}'; expected one of: {', '.join(_UPLOAD_TYPES)}")


@router.post('/uploads')
def create_upload(body: CreateUpload, user_id: str = Depends(current_user)) -> dict:
    body.check()
    upload_id = str(uuid4())
    execute('''INSERT INTO file_uploads
               (id, owner_id, upload_type, course_name, title, year, file_name, file_url)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
            [upload_id, user_id, body.upload_type, body.course_name.strip(), body.title,
             body.year, body.file_name, body.file_url])
    return {'id': upload_id, 'status': 'pending'}


@router.get('/uploads')
def list_uploads(status: str | None = None, user_id: str = Depends(current_user)) -> dict:
    sql, params = _SELECT, [user_id]
    if status is not None:
        if status not in _STATUSES:
            raise HTTPException(400, f"unknown status '{status}'; expected one of: {', '.join(_STATUSES)}")
        sql += ' AND status = ?'
        params.append(status)
    return {'uploads': records(sql + ' ORDER BY created_at DESC, rowid DESC', params)}


@router.get('/uploads/{id}')
def get_upload(id: str, user_id: str = Depends(current_user)) -> dict:
    upload = fetch_one(_SELECT + ' AND id = ?', [user_id, id])
    if upload is None:
        raise HTTPException(404, f"upload '{id}' not found")
    return upload
