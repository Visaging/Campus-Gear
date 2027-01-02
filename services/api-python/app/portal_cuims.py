"""Short-lived, one-user CUIMS interactions. No login runs without a human answer."""
from dataclasses import dataclass
from secrets import compare_digest, token_hex
from threading import Lock, Timer
from time import monotonic

import requests
from fastapi import HTTPException

from . import portal_store as store, portal_transport as transport
from .portal_credentials import seal, unseal

_TTL = 300
_CAPACITY = 128


@dataclass(eq=False, repr=False)
class _Interaction:
    link: store.Link
    sealed: str
    expires: float
    nonce: str = ''
    challenge: transport.Challenge | None = None


# The interaction object itself identifies a generation, including reconnects
# with the same ID and no stored password. In-flight sessions belong to the
# requesting thread, not the cache, so revocation never closes a busy socket.
_pending: dict[str, _Interaction] = {}
_lock = Lock()
_timer: Timer | None = None
# Serialize link mutations and final writes per user, without holding the cache
# lock over database I/O. No lock is held while contacting CUIMS.
_writes = tuple(Lock() for _ in range(64))


def _writer(uid):
    return _writes[hash(uid) % len(_writes)]


def _drop(uid):
    interaction = _pending.pop(uid, None)
    if interaction and interaction.challenge:
        interaction.challenge.session.close()


def _live(uid):
    interaction = _pending.get(uid)
    if interaction and interaction.expires <= monotonic():
        _drop(uid)
        return None
    return interaction


def _sweep():
    global _timer
    with _lock:
        _timer = None
        for uid in list(_pending):
            _live(uid)
        _schedule_cleanup()


def _schedule_cleanup():
    global _timer
    if _pending and _timer is None:
        _timer = Timer(30, _sweep)
        _timer.daemon = True
        _timer.start()


def _replace(interaction):
    uid = interaction.link.uid
    _drop(uid)
    if len(_pending) >= _CAPACITY:
        _drop(next(iter(_pending)))
    _pending[uid] = interaction
    _schedule_cleanup()


def _check_current(interaction):
    if _live(interaction.link.uid) is not interaction:
        raise HTTPException(409, 'Portal interaction changed. Request a fresh CAPTCHA.')


def connect(uid: str, portal_id: str, password: str, remember: bool) -> str:
    sealed = seal(password) if password else None
    with _writer(uid):
        if sealed and not portal_id:
            portal_id = store.linked_account(uid).portal_user_id
        account_id = store.connect(uid, portal_id, sealed if remember else '')
        with _lock:
            if not remember and sealed:
                link = store.Link(uid, account_id, portal_id, '')
                _replace(_Interaction(link, sealed, monotonic() + _TTL))
            else:
                _drop(uid)
        return account_id


def disconnect(uid: str):
    with _writer(uid):
        store.disconnect(uid)
        with _lock:
            _drop(uid)


def manual_sync(uid, kind, payload, name, portal_id):
    with _writer(uid):
        result = store.save_manual(uid, kind, payload, name=name, portal_id=portal_id)
        with _lock:
            current = _live(uid)
            if current and portal_id and portal_id != current.link.portal_user_id:
                _drop(uid)
        return result


def status(uid: str):
    with _writer(uid):
        account = store.account_status(uid)
        if not account:
            return None, 'reconnect'
        account_id = account.pop('id')
        saved = account.pop('has_saved')
        portal_id = account['portal_user_id']
        if not portal_id:
            return account, 'reconnect'
        if saved:
            return account, 'saved'
        with _lock:
            current = _live(uid)
            if current and current.sealed and current.link == store.Link(uid, account_id, portal_id, ''):
                return account, 'temporary'
        return account, 'reconnect'


def stage(uid: str):
    with _writer(uid):
        link = store.linked_account(uid)
        with _lock:
            if link.encrypted_creds:
                sealed, expires = link.encrypted_creds, monotonic() + _TTL
            else:
                current = _live(uid)
                if not current or current.link != link or not current.sealed:
                    raise HTTPException(400, 'Connect your CUIMS credentials first.')
                # Refreshing the image must not extend an opted-out credential's lifetime.
                sealed, expires = current.sealed, current.expires
            unseal(sealed)  # Reject damaged records before making any remote request.
            interaction = _Interaction(link, sealed, expires)
            _replace(interaction)

    session = requests.Session()
    try:
        challenge, image = transport.stage(session, link.portal_user_id)
        nonce = token_hex(32)
        with _writer(uid), _lock:
            _check_current(interaction)
            interaction.nonce = nonce
            interaction.challenge = challenge
        return {'captcha_nonce': nonce, 'captcha_image': image}
    except Exception:
        session.close()
        with _lock:
            if _pending.get(uid) is interaction:
                _drop(uid)
        raise


def submit(uid: str, nonce: str, answer: str, portal_id: str):
    with _lock:
        interaction = _live(uid)
        if (not interaction or not interaction.challenge or not nonce.isascii()
                or not compare_digest(interaction.nonce, nonce)):
            raise HTTPException(400, 'Invalid or expired CAPTCHA. Request a fresh image.')
        link = interaction.link
        if portal_id and link.portal_user_id.casefold() != portal_id.casefold():
            raise HTTPException(400, 'The CAPTCHA belongs to a different portal ID.')
        # Consume the challenge and transient credential before releasing the lock.
        challenge, sealed = interaction.challenge, interaction.sealed
        interaction.challenge, interaction.sealed, interaction.nonce = None, '', ''

    try:
        with _writer(uid):
            if store.linked_account(uid) != link:
                raise HTTPException(409, 'Portal account changed. Reconnect to continue.')
            with _lock:
                _check_current(interaction)
        result = transport.submit(challenge, link.portal_user_id, unseal(sealed), answer)
        with _writer(uid):
            with _lock:
                _check_current(interaction)
                _drop(uid)
            if result is None:
                store.require_captcha(uid, link)
                return None
            payload, avatar = result
            store.save_verified(link, payload, avatar)
            return len(payload['records'])
    finally:
        challenge.session.close()
        with _lock:
            if _pending.get(uid) is interaction:
                _drop(uid)
