"""Authentication handlers (register, login, me)."""

import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from jose import jwt
from passlib.context import CryptContext
from fastapi import HTTPException, status, Header
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr, Field, validator

from .config import jwt_secret, portal_cred_key
from .db import execute, fetch_one

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
security = HTTPBearer(auto_error=False)

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7  # 7 days


# ── Request / response models ─────────────────────────────────────

class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=6)
    name: str = Field(..., min_length=1, max_length=100)


class RegisterResponse(BaseModel):
    user_id: str


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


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


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


async def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = None,
) -> Optional[dict]:
    """Extract and validate the current user from the Authorization header."""
    if not credentials:
        return None
    try:
        payload = jwt.decode(
            credentials.credentials, jwt_secret(), algorithms=[ALGORITHM]
        )
        user_id: str = payload.get("sub")
        if user_id is None:
            return None
    except jwt.ExpiredSignatureError:
        return None
    except jwt.InvalidTokenError:
        return None

    row = fetch_one(
        "SELECT id, email, name, portal_user_id, full_name, avatar_url FROM users WHERE id = ?",
        [user_id],
    )
    if not row:
        return None
    return dict(row)


def require_user(
    credentials: Optional[HTTPAuthorizationCredentials] = None,
) -> dict:
    """Dependency that requires a valid authenticated user."""
    import asyncio

    # FastAPI will call this as a dependency; we handle sync internally
    user = None
    if credentials:
        try:
            payload = jwt.decode(
                credentials.credentials, jwt_secret(), algorithms=[ALGORITHM]
            )
            user_id: str = payload.get("sub")
            if user_id:
                row = fetch_one(
                    "SELECT id, email, name, portal_user_id, full_name, avatar_url FROM users WHERE id = ?",
                    [user_id],
                )
                if row:
                    user = dict(row)
        except Exception:
            user = None
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization token",
        )
    return user


def user_id_from_headers(authorization: Optional[str] = None) -> str:
    """Extract user_id from an Authorization: Bearer <token> header string."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization token",
        )
    token = authorization[len("Bearer ") :]
    try:
        payload = jwt.decode(token, jwt_secret(), algorithms=[ALGORITHM])
        user_id: str = payload.get("sub")
        if not user_id:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token",
            )
        return user_id
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expired",
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token",
        )
