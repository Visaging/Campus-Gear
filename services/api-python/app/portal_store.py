"""Account-scoped portal storage. Manual snapshots never count as CUIMS verification."""
import json
from dataclasses import dataclass, field
from uuid import uuid4

from fastapi import HTTPException

from .db import batch, execute, fetch_one, records


# Existing databases can have multiple links. Match the Rust adapter's first link,
# not /auth/me's most recently updated header identity.
_FIRST = '(SELECT id FROM portal_accounts WHERE user_id = ? ORDER BY rowid LIMIT 1)'
_HEALTH = {'synced': 'healthy', 'captcha_required': 'captcha_needed', 'manual': 'manual_only'}


@dataclass(frozen=True)
class Link:
    uid: str
    id: str
    portal_user_id: str
    encrypted_creds: str = field(repr=False)


def linked_account(uid: str) -> Link:
    row = fetch_one(f'''SELECT id, portal_user_id, encrypted_creds FROM portal_accounts
                        WHERE id = {_FIRST}''', [uid])
    if not row or not row['portal_user_id']:
        raise HTTPException(400, 'Connect your CUIMS account first.')
    return Link(uid, **row)


def _ensure_account(uid):
    # There is no UNIQUE(user_id); don't race two first-time imports with a read then insert.
    return ('''INSERT INTO portal_accounts (id, user_id, portal_name, sync_status)
               SELECT ?, ?, 'CUIMS', 'manual'
               WHERE NOT EXISTS (SELECT 1 FROM portal_accounts WHERE user_id = ?)''',
            [str(uuid4()), uid, uid])


def _update_link(uid, portal_id, sealed=None, name='', manual_sync=False):
    # None means preserve the current password, '' means explicitly forget it.
    # Never move credentials or displayed identity across portal IDs.
    return (f'''UPDATE portal_accounts SET
                encrypted_creds = COALESCE(?, CASE WHEN ? <> '' AND portal_user_id <> ? COLLATE NOCASE
                                                   THEN '' ELSE encrypted_creds END),
                full_name = CASE WHEN ? <> '' AND portal_user_id <> ? COLLATE NOCASE THEN '' ELSE full_name END,
                avatar_url = CASE WHEN ? <> '' AND portal_user_id <> ? COLLATE NOCASE THEN '' ELSE avatar_url END,
                portal_name = COALESCE(NULLIF(?, ''), portal_name),
                portal_user_id = COALESCE(NULLIF(?, ''), portal_user_id),
                sync_status = 'manual', updated_at = datetime('now'),
                last_sync_at = CASE WHEN ? THEN datetime('now') ELSE last_sync_at END
                WHERE id = {_FIRST}''',
            [sealed, portal_id, portal_id, portal_id, portal_id, portal_id, portal_id,
             name, portal_id, int(manual_sync), uid])


def connect(uid, portal_id, sealed):
    batch([_ensure_account(uid), _update_link(uid, portal_id, sealed)])
    account = fetch_one(f'SELECT id FROM portal_accounts WHERE id = {_FIRST}', [uid])
    if not account:
        raise HTTPException(409, 'Portal account changed. Reconnect to continue.')
    return account['id']


def disconnect(uid):
    execute(f'''UPDATE portal_accounts SET encrypted_creds = '', sync_status = 'idle',
                updated_at = datetime('now') WHERE id = {_FIRST}''', [uid])


def require_captcha(uid, link: Link | None = None):
    sql = f'''UPDATE portal_accounts SET sync_status = 'captcha_required',
              last_sync_at = datetime('now'), updated_at = datetime('now') WHERE id = {_FIRST}'''
    params = [uid]
    if link:
        sql += " AND id = ? AND portal_user_id = ? AND encrypted_creds = ? AND sync_status <> 'idle'"
        params.extend([link.id, link.portal_user_id, link.encrypted_creds])
    execute(sql, params)


def _encode(payload):
    try:
        return json.dumps(payload, allow_nan=False, separators=(',', ':'))
    except (ValueError, TypeError, RecursionError):
        raise HTTPException(400, 'Invalid snapshot payload.') from None


def _decode(text):
    try:
        payload = json.loads(text)
        # Reject non-finite numbers (including overflowing exponents) before JSON response rendering.
        json.dumps(payload, allow_nan=False)
        return payload
    except (ValueError, TypeError, RecursionError):
        return None


def _profile_update(uid, snapshot_id, profile, portal_id=''):
    semester = profile.get('semester', 0)
    name = profile.get('full_name', '')
    return ('''UPDATE users SET
               name = CASE WHEN ? <> '' AND (TRIM(name) = '' OR name = ? COLLATE NOCASE
                           OR email LIKE '%@cuims.campusgear.local') THEN ? ELSE name END,
               semester = CASE WHEN ? > 0 THEN ? ELSE semester END,
               year = CASE WHEN ? > 0 AND COALESCE(year, 0) = 0 THEN ? ELSE year END,
               branch = CASE WHEN TRIM(COALESCE(branch, '')) = '' THEN ? ELSE branch END,
               cgpa = CASE WHEN COALESCE(cgpa, 0) <= 0 AND ? > 0 THEN ? ELSE cgpa END,
               updated_at = datetime('now')
               WHERE id = ? AND EXISTS (SELECT 1 FROM portal_snapshots WHERE id = ?)''',
            [name, portal_id, name, semester, semester, semester, (semester + 1) // 2,
             profile['branch'], profile['cgpa'], profile['cgpa'], uid, snapshot_id])


def save_manual(uid, kind, payload, *, name='', portal_id='', pasted=False):
    snapshot_id = str(uuid4())
    statements = [_ensure_account(uid)]
    if not pasted:
        statements.append(_update_link(uid, portal_id, name=name, manual_sync=True))
    statements.append((f'''INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload)
                           VALUES (?, {_FIRST}, ?, ?)''', [snapshot_id, uid, kind, _encode(payload)]))
    if pasted and kind == 'profile':
        statements.append(_profile_update(uid, snapshot_id, payload['profile']))
    batch(statements)
    result = fetch_one('SELECT portal_account_id, captured_at FROM portal_snapshots WHERE id = ?', [snapshot_id])
    if not result:
        raise HTTPException(500, 'Could not reload portal snapshot.')
    return {'snapshot_id': snapshot_id, 'snapshot_type': kind, **result}


def save_verified(link: Link, payload, avatar):
    # A disconnect or credential change while the remote request was in flight
    # must not bring the old connection back or update the new account's profile.
    snapshot_id = str(uuid4())
    profile = payload['profile']
    batch([
        ('''INSERT INTO portal_snapshots (id, portal_account_id, snapshot_type, payload)
            SELECT ?, id, 'attendance', ? FROM portal_accounts
            WHERE user_id = ? AND id = ? AND portal_user_id = ? AND encrypted_creds = ?
              AND sync_status <> 'idle' ''',
         [snapshot_id, _encode(payload), link.uid, link.id, link.portal_user_id, link.encrypted_creds]),
        ('''UPDATE portal_accounts SET sync_status = 'synced', last_sync_at = datetime('now'),
            updated_at = datetime('now'), full_name = COALESCE(NULLIF(?, ''), full_name),
            avatar_url = COALESCE(NULLIF(?, ''), avatar_url)
            WHERE id = ? AND EXISTS (SELECT 1 FROM portal_snapshots WHERE id = ?)''',
         [profile['full_name'], avatar, link.id, snapshot_id]),
        _profile_update(link.uid, snapshot_id, profile, link.portal_user_id),
    ])
    if not fetch_one('SELECT id FROM portal_snapshots WHERE id = ?', [snapshot_id]):
        raise HTTPException(409, 'Portal account changed. Reconnect to continue.')


def _count(snapshot):
    payload = snapshot['payload']
    rows = payload.get('records') if isinstance(payload, dict) else None
    return len(rows) if isinstance(rows, list) else 0


def _diff(snapshots):
    if not snapshots:
        return 'No portal snapshots synced yet.'
    count = _count(snapshots[0])
    if len(snapshots) == 1:
        return f'Initial snapshot captured ({count} records).'
    delta = count - _count(snapshots[1])
    if delta == 0:
        return f'Unchanged since previous sync ({count} records).'
    change = f'+{delta} records added' if delta > 0 else f'{delta} records'
    return f'{change} since previous sync ({count} total).'


def account_status(uid):
    # Return only the presence of credentials, never the stored value or any snapshots.
    return fetch_one(f'''SELECT id, portal_name, portal_user_id, sync_status, last_sync_at,
                                COALESCE(encrypted_creds, '') <> '' AS has_saved
                         FROM portal_accounts WHERE id = {_FIRST}''', [uid])


def snapshot(uid):
    account = fetch_one(f'''SELECT id, portal_name, portal_user_id, sync_status, last_sync_at
                            FROM portal_accounts WHERE id = {_FIRST}''', [uid])
    snapshots = []
    health = 'disconnected'
    if account:
        health = _HEALTH.get(account['sync_status'], 'idle')
        snapshots = records('''SELECT id, snapshot_type, payload, captured_at FROM portal_snapshots
                               WHERE portal_account_id = ? ORDER BY captured_at DESC, rowid DESC LIMIT 20''',
                            [account['id']])
        for item in snapshots:
            item['payload'] = _decode(item['payload'])
    return {'account': account, 'snapshots': snapshots, 'credential_health': health,
            'diff_summary': _diff(snapshots)}
