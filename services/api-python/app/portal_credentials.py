"""Separate app account authentication from the student's interactive CUIMS login."""
import re
import secrets
from uuid import uuid4

import bcrypt
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from fastapi import HTTPException

from .config import portal_cred_key
from .db import execute, fetch_one

BRIDGE_DOMAIN = '@cuims.campusgear.local'


def display_id(value: str) -> str:
    if value.lower().endswith(BRIDGE_DOMAIN):
        return value[:-len(BRIDGE_DOMAIN)].strip()
    return value


def seal(password: str) -> str:
    """Worker format: hex of 12-byte nonce followed by ciphertext and tag, no AAD."""
    nonce = secrets.token_bytes(12)
    cipher = ChaCha20Poly1305(portal_cred_key())
    return (nonce + cipher.encrypt(nonce, password.encode(), None)).hex()


def unseal(record: str) -> str:
    cipher = ChaCha20Poly1305(portal_cred_key())
    try:
        data = bytes.fromhex(record)
        password = cipher.decrypt(data[:12], data[12:], None).decode()
        if password:
            return password
    except (ValueError, TypeError, InvalidTag):
        pass
    raise HTTPException(400, 'Saved CUIMS credentials unavailable. Please reconnect.')


def app_sign_in(portal_id: str, password: str) -> str:
    """Match the clients' register/login bridge, never a self-asserted portal_accounts ID."""
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,199}', portal_id):
        raise HTTPException(400, 'A valid portal user ID is required.')
    raw = password.encode()
    if not password.strip() or len(raw) > 72:
        raise HTTPException(400, 'Invalid app password length.')
    email = portal_id.lower() + BRIDGE_DOMAIN
    lookup = 'SELECT id, password_hash FROM users WHERE email = ? COLLATE NOCASE ORDER BY rowid LIMIT 1'
    user = fetch_one(lookup, [email])
    if not user:
        if len(password) < 6:
            raise HTTPException(400, 'App passwords must be at least 6 characters.')
        uid = str(uuid4())
        hashed = bcrypt.hashpw(raw, bcrypt.gensalt()).decode('ascii')
        # If another registration won the race, verify its password below.
        execute('''INSERT INTO users (id, email, password_hash, name)
                   SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE email = ? COLLATE NOCASE)
                   ON CONFLICT(email) DO NOTHING''', [uid, email, hashed, portal_id, email])
        user = fetch_one(lookup, [email])
        if user and user['id'] == uid:
            return uid
    if user:
        try:
            if bcrypt.checkpw(raw, user['password_hash'].encode('ascii')):
                return user['id']
        except ValueError:
            pass  # Invalid/unsupported hash: never reset a pre-existing account here.
    raise HTTPException(401, 'Invalid user ID or password.')
