"""Synchronous libSQL access for FastAPI's worker threads."""

import sqlite3
from pathlib import Path
from urllib.parse import urlsplit

from libsql_client import create_client_sync

from .config import database_url, is_production, turso_auth_token

_MIGRATIONS = Path(__file__).resolve().parents[2] / 'api' / 'migrations'


def create_client():
    url = database_url()
    parsed = urlsplit(url)
    if parsed.scheme in ('libsql', 'https', 'wss', 'http', 'ws'):
        token = turso_auth_token()
        if not parsed.hostname or (is_production() and not token):
            raise RuntimeError('Remote DATABASE_URL requires a host and database authorization')
        # libsql-client defaults to a WebSocket upgrade that hosted Turso rejects.
        if parsed.scheme == 'libsql' and parsed.hostname.endswith('.turso.io'):
            url = parsed._replace(scheme='https').geturl()
        return create_client_sync(url, auth_token=token)
    if '://' in url and parsed.scheme != 'file':
        raise RuntimeError('Unsupported DATABASE_URL scheme')
    path = parsed.path if parsed.scheme == 'file' else url
    if not path or path == ':memory:':
        raise RuntimeError('A persistent SQLite file is required')
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    return create_client_sync(url if parsed.scheme == 'file' else 'file:' + path)


def execute(sql: str, params: list | None = None):
    with create_client() as client:
        return client.execute(sql, params)


def batch(statements: list[tuple[str, list]]):
    """Execute all statements in a single transaction, including over HTTP."""
    with create_client() as client:
        return client.batch(statements)


def query(sql: str, params: list | None = None):
    return execute(sql, params).rows


def records(sql: str, params: list | None = None) -> list[dict]:
    return [row.asdict() for row in query(sql, params)]


def fetch_one(sql: str, params: list | None = None) -> dict | None:
    rows = query(sql, params)
    return rows[0].asdict() if rows else None


def _sql(*files: str) -> list[str]:
    statements = []
    for name in files:
        pending = ''
        for line in (_MIGRATIONS / name).read_text(encoding='utf-8').splitlines():
            if not line.strip() or line.lstrip().startswith('--'):
                continue
            pending += line + '\n'
            if sqlite3.complete_statement(pending):
                statements.append(pending)
                pending = ''
        if pending:
            raise RuntimeError(f'Incomplete migration: {name}')
    return statements


# Keep these in sync with the shared Rust schema. 007 is an unguarded ALTER.
_COLUMNS = {
    'users': ['semester INTEGER NOT NULL DEFAULT 0'],
    'portal_accounts': ["full_name TEXT NOT NULL DEFAULT ''", "avatar_url TEXT NOT NULL DEFAULT ''"],
    'streaks': ["claimed_perks TEXT NOT NULL DEFAULT ''", 'freeze_tokens INTEGER NOT NULL DEFAULT 0'],
    'sprint_logs': ["proof_hash TEXT NOT NULL DEFAULT ''"],
    'resume_docs': ["template TEXT NOT NULL DEFAULT 'classic'"],
    'gig_profiles': ['is_bookmarked INTEGER NOT NULL DEFAULT 0'],
    'quests': ["track TEXT NOT NULL DEFAULT ''", "prompt TEXT NOT NULL DEFAULT ''", 'hint TEXT',
               'level INTEGER NOT NULL DEFAULT 1', "source TEXT NOT NULL DEFAULT 'legacy'"],
}
_PYQ_COLUMNS = {
    'pyq_papers': ['file_name TEXT', 'file_type TEXT'],
    'questions': ['topic_match_confidence REAL DEFAULT 1.0', 'out_of_syllabus INTEGER DEFAULT 0'],
}


def migrate() -> None:
    base = _sql('001_initial.sql', '002_module_data.sql', '003_module_data2.sql',
                '004_module_data3.sql', '005_worker.sql', '006_profile.sql')
    quests = _sql('008_shellquest_generated.sql', '009_streak_checkins.sql')
    indexes = _sql('010_pyq_batch.sql')
    with create_client() as client:
        shares = {row['name'] for row in client.execute('PRAGMA table_info(share_links)').rows}
        if {'user_id', 'payload'} <= shares and 'owner_id' not in shares:
            # Archive payloads intact. Legacy requests never proved publication rights.
            base.insert(0, 'ALTER TABLE share_links RENAME TO share_links_legacy_python')
            base.append('''INSERT INTO share_links(id,slug,share_type,views,created_at,expires_at)
                           SELECT id,slug,share_type,views,created_at,expires_at
                           FROM share_links_legacy_python''')
        tables = [*_COLUMNS, *_PYQ_COLUMNS]
        results = client.batch(base + [f'PRAGMA table_info({table})' for table in tables])
        existing = {table: {row['name'] for row in info.rows}
                    for table, info in zip(tables, results[len(base):], strict=True)}

        def additions(columns):
            return [f'ALTER TABLE {table} ADD COLUMN {column}'
                    for table, definitions in columns.items() for column in definitions
                    if column.split()[0] not in existing[table]]

        client.batch(additions(_COLUMNS) + quests + additions(_PYQ_COLUMNS) + indexes)
