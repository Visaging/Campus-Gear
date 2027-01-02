"""Campus Gear portal routes. App sign-in and successful CUIMS sync are separate events."""
from secrets import token_hex
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import portal_cuims as cuims, portal_store as store
from .auth import create_access_token, current_user, user_id_from_headers
from .portal_credentials import app_sign_in, display_id
from .portal_parsing import parse_pasted


class _PortalRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handle_private_request(request: Request):
            try:
                response = await handle(request)
            except RequestValidationError:
                # Default FastAPI errors may include the submitted password or pasted data.
                raise HTTPException(400, 'Invalid portal request.') from None
            response.headers['Cache-Control'] = 'no-store'
            return response

        return handle_private_request


router = APIRouter(route_class=_PortalRoute)


class _Body(BaseModel):
    model_config = ConfigDict(strict=True, hide_input_in_errors=True)
    consent: bool = True  # Legacy clients express consent by initiating the operation.

    @field_validator('consent')
    @classmethod
    def require_consent(cls, value: bool) -> bool:
        if not value:
            raise HTTPException(403, 'Portal consent is required.')
        return value


class _Connect(_Body):
    portal_user_id: str | None = Field(None, max_length=200)
    password: str | None = Field(None, max_length=256, repr=False)
    stay_logged_in: bool = True


class _Attempt(_Body):
    portal_name: str | None = Field(None, max_length=100)


class _Captcha(_Body):
    captcha_nonce: str = Field(min_length=1, max_length=64, repr=False)
    captcha_answer: str = Field(min_length=1, max_length=64, repr=False)
    # Legacy clients still send these. Neither can replace a staged credential.
    portal_user_id: str = Field('', min_length=1, max_length=100)
    password: str = Field('', max_length=256, repr=False)


class _Snapshot(_Body):
    snapshot_type: str = Field(min_length=1, max_length=64)

    @field_validator('snapshot_type')
    @classmethod
    def trim_kind(cls, value: str) -> str:
        return _required(value, 'snapshot_type')


class _Sync(_Snapshot):
    portal_name: str | None = Field(None, max_length=200)
    portal_user_id: str | None = Field(None, max_length=200)
    payload: Any = Field(repr=False)


class _Import(_Snapshot):
    raw_text: str = Field(max_length=500_000, repr=False)


def _required(value: str, field: str) -> str:
    if not value.strip():
        raise HTTPException(400, f'{field} is required.')
    return value.strip()


@router.get('/portal/snapshot')
def snapshot(uid: str = Depends(current_user)):
    return store.snapshot(uid)


@router.get('/portal/status')
def status(uid: str = Depends(current_user)):
    account, verification = cuims.status(uid)
    return {'adapter': 'CUIMS', 'automated': False, 'account': account, 'verification': verification,
            'message': 'CUIMS login requires a CAPTCHA. Enter the displayed code or use manual paste import.'}


@router.post('/portal/connect')
def connect(body: _Connect, authorization: str | None = Header(None)):
    portal_id = display_id((body.portal_user_id or '').strip())
    password = body.password or ''
    if authorization is not None:
        uid = user_id_from_headers(authorization)
        if not uid:
            raise HTTPException(401, 'Missing or invalid Authorization token.')
        account_id = cuims.connect(uid, portal_id, password, body.stay_logged_in)
        # Rust's legacy flag denotes a new saved credential, not remote verification.
        return {'portal_account_id': account_id, 'synced': bool(password and body.stay_logged_in)}

    if 'stay_logged_in' not in body.model_fields_set:
        raise HTTPException(401, 'Missing or invalid Authorization token.')
    uid = app_sign_in(portal_id, password)
    cuims.connect(uid, portal_id, password, body.stay_logged_in)
    return {'access_token': create_access_token(uid), 'refresh_token': token_hex(32),
            'user': {'id': uid, 'portal_user_id': portal_id}}


@router.post('/portal/disconnect')
def disconnect(uid: str = Depends(current_user)):
    cuims.disconnect(uid)
    return {'cleared': True}


@router.post('/portal/attempt-sync')
def attempt_sync(body: _Attempt, uid: str = Depends(current_user)):
    store.require_captcha(uid)
    return {'automated': False, 'sync_status': 'captcha_required',
            'message': 'Unattended sync is blocked by CUIMS CAPTCHA. Use CAPTCHA-guided auto-sync or manual paste import.'}


@router.get('/portal/captcha')
def captcha(uid: str = Depends(current_user), portal_name: str | None = Query(None, max_length=100)):
    return cuims.stage(uid)


@router.post('/portal/sync-captcha')
def sync_captcha(body: _Captcha, uid: str = Depends(current_user)):
    portal_id = display_id(body.portal_user_id.strip())
    if body.portal_user_id and not portal_id:
        raise HTTPException(400, 'Invalid portal user ID.')
    count = cuims.submit(uid, _required(body.captcha_nonce, 'captcha_nonce'),
                         _required(body.captcha_answer, 'captcha_answer'), portal_id)
    if count is None:
        return {'automated': False, 'sync_status': 'captcha_required', 'scraped_count': 0,
                'message': 'CAPTCHA was incorrect or login failed. Please try again.'}
    return {'automated': True, 'sync_status': 'synced', 'scraped_count': count,
            'message': 'Synced successfully via CAPTCHA login.'}


@router.post('/portal/sync')
def sync(body: _Sync, uid: str = Depends(current_user)):
    if body.payload is None:
        raise HTTPException(400, 'payload is required.')
    return cuims.manual_sync(uid, body.snapshot_type, body.payload, (body.portal_name or '').strip(),
                             display_id((body.portal_user_id or '').strip()))


@router.post('/portal/import')
def import_pasted(body: _Import, uid: str = Depends(current_user)):
    kind = body.snapshot_type
    rows = parse_pasted(kind, _required(body.raw_text, 'raw_text'))
    preview = {'snapshot_type': kind, 'source': 'paste', 'parsed_count': len(rows), 'records': rows}
    if kind == 'marks':
        preview['marks'] = rows
    elif kind in ('education', 'qualifications'):
        preview['qualifications'] = rows
    elif kind == 'profile':
        preview['profile'] = {
            'program': next((r['program'] for r in rows if 'program' in r), ''),
            'branch': next((r['branch'] for r in rows if 'branch' in r), ''),
            'cgpa': next((r['cgpa'] for r in rows if 'cgpa' in r), 0.0),
            'records': rows,
        }
    snapshot = store.save_manual(uid, kind, preview, pasted=True)
    return {'snapshot_id': snapshot['snapshot_id'], 'parsed_count': len(rows), 'preview': preview}
