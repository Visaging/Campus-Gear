"""Database access layer using libSQL client (async)."""

import os
from typing import Optional

from libsql_client import create_client_sync

from .config import database_url, turso_auth_token

_DB_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")


def get_db_path() -> str:
    """Return the absolute path to the local SQLite file for dev."""
    return os.path.join(_DB_PATH, "app.db")


def create_client():
    """Create a synchronous libSQL client.

    In production, connects to Turso remote. In dev, uses a local file.
    """
    url = database_url() or "file:./data/app.db"
    auth_token = turso_auth_token()

    if not url or url == "file:":
        url = "file:./data/app.db"

    if url.startswith("libsql://") and auth_token:
        return create_client_sync(url, auth_token=auth_token)
    elif url.startswith("libsql://"):
        return create_client_sync(url)
    else:
        # Local file path — keep the "file:" scheme prefix for libSQL
        path = url if url.startswith("file:") else f"file:{url}"
        os.makedirs(os.path.dirname(path.replace("file:", "")) or ".", exist_ok=True)
        return create_client_sync(path)


def execute(sql: str, params: list | None = None):
    """Execute a write statement."""
    client = create_client()
    try:
        if params:
            return client.execute(sql, params)
        return client.execute(sql)
    finally:
        client.close()


def query(sql: str, params: list | None = None):
    """Execute a read statement and return rows."""
    client = create_client()
    try:
        if params:
            result = client.execute(sql, params)
        else:
            result = client.execute(sql)
        return result.rows
    finally:
        client.close()


def fetch_one(sql: str, params: list | None = None) -> Optional[dict]:
    """Execute a read statement and return the first row as a dict."""
    rows = query(sql, params)
    if not rows:
        return None
    # libsql_client returns Row objects; convert to dict
    row = rows[0]
    try:
        return dict(row)
    except Exception:
        return row
