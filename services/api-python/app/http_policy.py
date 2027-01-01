"""HTTP limits and public error responses for the Campus Gear API."""

import re
from collections import OrderedDict
from io import BytesIO
from threading import Lock
from time import monotonic

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette._utils import get_route_path
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import ClientDisconnect
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send


_ORIGINS = ('https://campus-gear.pages.dev', 'http://localhost:3000', 'http://localhost:3001')
_UPLOADS = {'/pyq/upload-file', '/pyq/upload-files', '/pyq/syllabus-file', '/pyq/batch-upload'}
_CREDENTIALS = {'/auth/register', '/auth/login', '/auth/me', '/portal/connect'}
_MIB = 1024 * 1024
_TOO_MANY = 'too many requests — please slow down and try again shortly'


def _error(status: int, message: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({'error': message}, status_code=status, headers=headers)


class _Cors(CORSMiddleware):
    def preflight_response(self, request_headers: Headers) -> Response:
        response = super().preflight_response(request_headers)
        if response.status_code == 400:
            # Starlette's default denial is plain text. Don't reflect rejected headers.
            return _error(400, 'disallowed CORS preflight', {'Vary': 'Origin'})
        return response


# Fixed windows expire in insertion order; updating a count never extends a window.
_Windows = OrderedDict[str, tuple[float, int]]


def _take(windows: _Windows, host: str, now: float, limit: int) -> int:
    while windows and next(iter(windows.values()))[0] <= now:
        windows.popitem(last=False)
    expires, count = windows.get(host, (now + 60, 0))
    if count >= limit:
        return max(1, int(expires - now))
    windows[host] = expires, count + 1
    return 0


class _RateLimits:
    def __init__(self) -> None:
        self._lock = Lock()
        self._global: _Windows = OrderedDict()
        self._credentials: _Windows = OrderedDict()

    def reset(self) -> None:
        with self._lock:
            self._global.clear()
            self._credentials.clear()

    def retry_after(self, host: str, path: str) -> int:
        with self._lock:
            now = monotonic()
            retry = _take(self._global, host, now, 240)
            if retry or path not in _CREDENTIALS:
                return retry
            return _take(self._credentials, host, now, 20)


async def _read_body(request: Request, limit: int) -> bytes | JSONResponse:
    try:
        length = int(request.headers.get('content-length', '0'))
    except ValueError:
        length = -1
    if length < 0:
        return _error(400, 'invalid content length')
    if length > limit:
        return _error(413, 'request body too large')

    # Check every event before dispatch, even for routes that never read the body.
    # A single bounded buffer also avoids keeping a list of arbitrarily many chunks.
    with BytesIO() as body:
        async for chunk in request.stream():
            if body.tell() + len(chunk) > limit:
                return _error(413, 'request body too large')
            body.write(chunk)
        return body.getvalue()


class _RequestLimits:
    def __init__(self, app: ASGIApp, limits: _RateLimits) -> None:
        self.app = app
        self.limits = limits

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope['type'] != 'http':
            await self.app(scope, receive, send)
            return

        request = Request(scope, receive)
        path = get_route_path(scope)
        limit = 25 * _MIB if path in _UPLOADS else _MIB
        try:
            body = await _read_body(request, limit)
        except ClientDisconnect:
            return
        if isinstance(body, JSONResponse):
            await body(scope, receive, send)
            return

        # Only the ASGI server may resolve forwarding headers from trusted proxies.
        host = request.client.host if request.client else 'unknown'
        retry = self.limits.retry_after(host, path)
        if retry:
            response = _error(429, _TOO_MANY, {'Retry-After': str(retry)})
            await response(scope, receive, send)
            return

        # Replay once, then preserve the real disconnect channel for downstream ASGI.
        pending: Message | None = {'type': 'http.request', 'body': body, 'more_body': False}

        async def replay() -> Message:
            nonlocal pending
            if pending is None:
                return await receive()
            message, pending = pending, None
            return message

        await self.app(scope, replay, send)


def install(app: FastAPI) -> None:
    """Install before startup. Counters belong to this app instance in this worker."""
    limits = _RateLimits()
    app.state.reset_limits = limits.reset
    app.add_middleware(_RequestLimits, limits=limits)
    # Last added is outermost: preflights bypass quotas; errors still get CORS.
    app.add_middleware(_Cors, allow_origins=_ORIGINS, allow_headers=('*',),
                       allow_methods=('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'),
                       expose_headers=('Retry-After',))

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        detail = exc.detail if isinstance(exc.detail, str) else 'request failed'
        if exc.status_code == 404 and 'endpoint' not in request.scope:
            detail = 'not found'
        elif exc.status_code in (400, 404):
            # Only these router messages quote submitted choices or private identifiers.
            # Match through the last quote: the value can itself contain quotes and newlines.
            detail = re.sub(r"^(unknown (?:share_type|upload_type|status)|owner|upload|share|course) '.*'",
                            r'\1', detail, flags=re.DOTALL)
        return _error(exc.status_code, detail, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Pydantic's errors, locations and context can all contain submitted values.
        if any(error['type'] == 'json_invalid' for error in exc.errors()):
            return _error(400, 'invalid JSON')
        return _error(422, 'invalid request')

    @app.exception_handler(Exception)
    async def server_error(request: Request, exc: Exception) -> JSONResponse:
        # Starlette handles uncaught failures outside the user middleware stack.
        response = _error(500, 'internal server error')
        origin = request.headers.get('origin')
        if origin in _ORIGINS:
            CORSMiddleware.allow_explicit_origin(response.headers, origin)
        return response
