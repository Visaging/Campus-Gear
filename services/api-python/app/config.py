"""Environment-based configuration + secret handling.

Secrets come from env vars with dev-only fallbacks so local development works
with zero setup. When IDK_ENV=production, missing or malformed secrets cause a
hard startup failure instead of silently falling back.
"""

import os
import logging

logger = logging.getLogger(__name__)


def is_production() -> bool:
    for key in ("IDK_ENV", "APP_ENV", "ENVIRONMENT"):
        val = os.getenv(key, "").strip().lower()
        if val in ("production", "prod"):
            return True
    return False


# ── Required secrets ──────────────────────────────────────────────

DEV_JWT_SECRET = b"dev-secret-change-in-production"
DEV_PORTAL_CRED_KEY = b"dev-portal-cred-key-do-not-use!!"


def jwt_secret() -> bytes:
    """Signing/verifying secret for JWTs (HS256)."""
    val = os.getenv("JWT_SECRET", "")
    if val.strip():
        return val.encode()
    if is_production():
        raise RuntimeError("JWT_SECRET must be set when running in production")
    logger.warning(
        "JWT_SECRET is not set — using insecure dev fallback (do not use in production)"
    )
    return DEV_JWT_SECRET


def portal_cred_key() -> bytes:
    """32-byte key for portal credential encryption.

    Accepts 64 hex chars (with or without 0x) or a raw 32-byte string.
    """
    val = os.getenv("PORTAL_CRED_KEY", "")
    if val.strip() and len(val.encode()) == 32:
        return val.encode()
    raw = val.strip().removeprefix("0x")
    if len(raw) == 64 and all(c in '0123456789abcdefABCDEF' for c in raw):
        return bytes.fromhex(raw)
    if is_production():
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
    if not val and is_production():
        raise RuntimeError("DATABASE_URL must be set when running in production")
    return val or "file:./data/app.db"


def turso_auth_token() -> str | None:
    return (os.getenv('TURSO_AUTH_TOKEN', '').strip()
            or os.getenv('LIBSQL_AUTH_TOKEN', '').strip() or None)


# ── Optional AI config ────────────────────────────────────────────

_LIMITS = {'PYQ_VISION_CONCURRENCY': (3, 4), 'PYQ_MATCH_CONCURRENCY': (4, 8)}


def concurrency(name: str) -> int:
    default, cap = _LIMITS[name]
    try:
        value = int(os.getenv(name, ''))
    except ValueError:
        return default
    return min(value, cap) if value > 0 else default


def openrouter_api_key() -> str | None:
    return os.getenv("OPENROUTER_API_KEY") or None


def openrouter_model() -> str:
    return os.getenv("OPENROUTER_MODEL", "").strip() or "particle-ai/particle-1:free"


def openrouter_fallback_model() -> str:
    # Second OpenRouter attempt when the primary model fails. The free-models
    # router picks an available free model for each request.
    return os.getenv("OPENROUTER_FALLBACK_MODEL", "").strip() or "openrouter/free"


def gemini_api_key() -> str | None:
    return os.getenv("GEMINI_API_KEY") or None


# Built-in Gemini model fallback chain, tried in order until one answers.
# Google retires model names regularly (`gemini-2.0-flash` is shut down), so a
# single hardcoded model is guaranteed to rot. All entries accept text+image.
# Mirrors the Rust chain in services/api/src/llm.rs.
GEMINI_MODEL_CHAIN = (
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-flash-latest",
)


def gemini_model_candidates() -> list[str]:
    """Ordered Gemini model candidates: `GEMINI_MODEL` env (if set) first,
    then the built-in fallback chain (deduplicated)."""
    out: list[str] = []
    env = os.getenv("GEMINI_MODEL", "").strip()
    if env:
        out.append(env)
    for model in GEMINI_MODEL_CHAIN:
        if model not in out:
            out.append(model)
    return out
