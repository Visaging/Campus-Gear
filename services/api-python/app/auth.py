"""Authentication handlers (register, login, me)."""

import logging
import secrets
from datetime import datetime, timedelta, timezone
from uuid import uuid4

import bcrypt
from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Depends, Header, HTTPException
from jose import JWTError, jwt
from pydantic import BaseModel, Field

from .config import jwt_secret
from .db import execute, fetch_one

router = APIRouter(prefix='/auth')
ALGORITHM = 'HS256'
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7


class LoginRequest(BaseModel, strict=True, hide_input_in_errors=True):
    email: str
    password: str = Field(repr=False)

    def credentials(self) -> tuple[str, bytes]:
        email = self.email.strip()
        password = self.password.encode()
        if not 1 <= len(email) <= 254 or not 1 <= len(password) <= 72:
            raise HTTPException(400, 'Invalid email or password length')
        return email, password


class RegisterRequest(LoginRequest):
    name: str


class RegisterResponse(BaseModel):
    user_id: str


class LoginResponse(BaseModel):
    access_token: str
    refresh_token: str


class MeResponse(BaseModel):
    id: str
    email: str
    name: str
    portal_user_id: str = ""
    full_name: str = ""
    avatar_url: str = ""


# ── Token helpers ─────────────────────────────────────────────────

def create_access_token(user_id: str) -> str:
    now = datetime.now(timezone.utc)
    exp = now + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {"sub": user_id, "exp": int(exp.timestamp())}
    return jwt.encode(payload, jwt_secret(), algorithm=ALGORITHM)


def user_id_from_headers(authorization: str | None = None) -> str:
    invalid = HTTPException(401, 'missing or invalid Authorization token')
    if not authorization or not authorization.startswith('Bearer '):
        raise invalid
    try:
        payload = jwt.decode(authorization[7:], jwt_secret(), algorithms=[ALGORITHM],
                             options={'require_exp': True, 'require_sub': True})
    except (JWTError, TypeError, ValueError):
        raise invalid from None
    if not isinstance(payload['sub'], str) or not payload['sub'].strip():
        raise invalid
    return payload['sub']


def current_user(authorization: str | None = Header(None)) -> str:
    return user_id_from_headers(authorization)


@router.post('/register')
def register(body: RegisterRequest) -> RegisterResponse:
    email, password = body.credentials()
    name = body.name.strip()
    if not 1 <= len(name) <= 100 or len(body.password) < 6:
        raise HTTPException(400, 'Invalid name or password length')
    try:
        validate_email(email, check_deliverability=False)
    except EmailNotValidError:
        raise HTTPException(400, 'invalid email') from None
    uid = str(uuid4())
    hashed = bcrypt.hashpw(password, bcrypt.gensalt()).decode('ascii')
    result = execute('''INSERT INTO users(id,email,password_hash,name) VALUES (?,?,?,?)
                        ON CONFLICT(email) DO NOTHING''', [uid, email, hashed, name])
    if result.rows_affected == 0:
        raise HTTPException(409, 'an account with this email already exists')
    return RegisterResponse(user_id=uid)


@router.post('/login')
def login(body: LoginRequest) -> LoginResponse:
    email, password = body.credentials()
    user = fetch_one('SELECT id,password_hash FROM users WHERE email=?', [email])
    if user:
        try:
            valid = bcrypt.checkpw(password, user['password_hash'].encode('ascii'))
        except ValueError:
            valid = False
        if valid:
            return LoginResponse(access_token=create_access_token(user['id']),
                                 refresh_token=secrets.token_hex(32))
    raise HTTPException(401, 'invalid email or password')


@router.get('/me')
def me(uid: str = Depends(current_user)) -> MeResponse:
    user = fetch_one('SELECT id,email,name FROM users WHERE id=?', [uid])
    if not user:
        raise HTTPException(401, 'missing or invalid Authorization token')
    try:
        portal = fetch_one('''SELECT portal_user_id,full_name,avatar_url FROM portal_accounts
                              WHERE user_id=? ORDER BY updated_at DESC, rowid DESC LIMIT 1''', [uid])
    except Exception:
        logging.getLogger(__name__).warning('Portal identity temporarily unavailable')
        portal = None
    if portal:
        user.update({key: value or '' for key, value in portal.items()})
    return MeResponse(**user)
