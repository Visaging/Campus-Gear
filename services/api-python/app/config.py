"""Environment-based configuration + secret handling.

Secrets come from env vars with dev-only fallbacks so local development works
with zero setup. When IDK_ENV=production, missing or malformed secrets cause a
hard startup failure instead of silently falling back.
"""

import os
import logging
from typing import List

logger = logging.getLogger(__name__)


def is_production() -> bool:
    for key in ("IDK_ENV", "APP_ENV", "ENVIRONMENT"):
        val = os.getenv(key, "").strip().lower()
        if val in ("production", "prod"):
            return True
    return False


PRODUCTION = is_production()

# ── Required secrets ──────────────────────────────────────────────

DEV_JWT_SECRET = b"dev-secret-change-in-production"
DEV_PORTAL_CRED_KEY = b"dev-portal-cred-key-do-not-use!!"


def jwt_secret() -> bytes:
    """Signing/verifying secret for JWTs (HS256)."""
    val = os.getenv("JWT_SECRET", "").strip()
    if val:
        return val.encode()
    if PRODUCTION:
        raise RuntimeError("JWT_SECRET must be set when running in production")
    logger.warning(
        "JWT_SECRET is not set — using insecure dev fallback (do not use in production)"
    )
    return DEV_JWT_SECRET


def portal_cred_key() -> bytes:
    """32-byte key for portal credential encryption.

    Accepts 64 hex chars (with or without 0x) or a raw 32-byte string.
    """
    val = os.getenv("PORTAL_CRED_KEY", "").strip()
    if val:
        raw = val[2:] if val.startswith("0x") else val
        try:
            decoded = bytes.fromhex(raw)
        except ValueError:
            decoded = raw.encode()
        if len(decoded) == 32:
            return decoded
    if PRODUCTION:
        raise RuntimeError(
            "PORTAL_CRED_KEY must be 32 bytes (64 hex chars or a raw 32-byte value)"
        )
    logger.warning(
        "PORTAL_CRED_KEY is not set/invalid — using insecure dev fallback "
        "(do not use in production)"
    )
    return DEV_PORTAL_CRED_KEY


def database_url() -> str:
    val = os.getenv("DATABASE_URL", "").strip()
    if not val and PRODUCTION:
        raise RuntimeError("DATABASE_URL must be set when running in production")
    return val or "file:./data/app.db"


def turso_auth_token() -> str | None:
    return os.getenv("TURSO_AUTH_TOKEN") or os.getenv("LIBSQL_AUTH_TOKEN")


# ── Optional AI / OCR config ──────────────────────────────────────

def openrouter_api_key() -> str | None:
    return os.getenv("OPENROUTER_API_KEY") or None


def gemini_api_key() -> str | None:
    return os.getenv("GEMINI_API_KEY") or None


def gemini_model() -> str | None:
    return os.getenv("GEMINI_MODEL") or None


def ocr_python() -> str | None:
    return os.getenv("OCR_PYTHON") or None


def ocr_script() -> str | None:
    return os.getenv("OCR_SCRIPT") or None


def ocrs_model_dir() -> str:
    return os.getenv("OCRS_MODEL_DIR", "./data/models")
