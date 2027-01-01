"""CampusCal events and iCalendar export."""

import re
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel

from .auth import current_user
from .db import execute, records

router = APIRouter()


class CreateEvent(BaseModel, strict=True):
    club_name: str
    title: str
    description: str | None = None
    starts_at: str
    ends_at: str | None = None
    location: str | None = None
    is_public: bool | None = None

    def event(self) -> dict:
        errors = []
        for key, limit in (('club_name', 120), ('title', 200), ('starts_at', 64)):
            value = getattr(self, key)
            if not 1 <= len(value) <= limit:
                errors.append(f'{key} is required (max {limit} characters)')
        for key, limit in (('description', 2000), ('ends_at', 64), ('location', 200)):
            if len(getattr(self, key) or '') > limit:
                errors.append(f'{key} must be at most {limit} characters')
        if errors:
            raise HTTPException(400, '; '.join(errors))
        for key in ('title', 'club_name', 'starts_at'):
            if not getattr(self, key).strip():
                raise HTTPException(400, f'{key} is required')
        start = self.starts_at.strip()
        return {
            'id': str(uuid4()), 'club_name': self.club_name.strip(), 'title': self.title.strip(),
            'description': (self.description or '').strip(), 'starts_at': start,
            'ends_at': (self.ends_at or '').strip() or start, 'location': (self.location or '').strip(),
            'is_public': self.is_public is not False,
        }


def public_events(limit: int = 100) -> list[dict]:
    events = records('''SELECT id, club_name, title, COALESCE(description, '') AS description,
                               starts_at, ends_at, COALESCE(location, '') AS location, is_public
                        FROM cal_events WHERE is_public=1 ORDER BY starts_at, rowid LIMIT ?''', [limit])
    for event in events:
        event['is_public'] = bool(event['is_public'])
    return events


@router.get('/cal/events')
def list_events() -> dict:
    return {'events': public_events()}


@router.post('/cal/events')
def create_event(body: CreateEvent, user_id: str = Depends(current_user)) -> dict:
    event = body.event()
    execute('''INSERT INTO cal_events
               (id, club_name, title, description, starts_at, ends_at, location, is_public)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
            [event['id'], event['club_name'], event['title'], event['description'], event['starts_at'],
             event['ends_at'], event['location'], int(event['is_public'])])
    return {'event': event}


def _parse_when(raw: str) -> date | datetime | None:
    value = raw.strip()
    try:
        if re.fullmatch(r'\d{4}-\d\d-\d\d', value):
            return date.fromisoformat(value)
        if re.fullmatch(r'\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?', value):
            return datetime.fromisoformat(value)
        if re.fullmatch(r'\d{4}-\d\d-\d\d[Tt ]\d\d:\d\d:\d\d(\.\d+)?([Zz]|[+-]\d\d:\d\d)', value):
            return datetime.fromisoformat(value.upper()).astimezone(UTC)
    except (ValueError, OverflowError):
        return None
    return None


def _times(starts_at: str, ends_at: str) -> tuple[str, str] | None:
    start, end = _parse_when(starts_at), _parse_when(ends_at)
    if start is None:
        return None
    # A floating time has no UTC offset. Never interpret it in the server's zone.
    try:
        if isinstance(start, datetime):
            if not isinstance(end, datetime) or start.tzinfo != end.tzinfo or end <= start:
                end = start + timedelta(hours=1)
            fmt = '%Y%m%dT%H%M%S' + ('Z' if start.tzinfo else '')
            return 'DTSTART:' + start.strftime(fmt), 'DTEND:' + end.strftime(fmt)
        if end is None or isinstance(end, datetime) or end <= start:
            end = start + timedelta(days=1)
        return f'DTSTART;VALUE=DATE:{start:%Y%m%d}', f'DTEND;VALUE=DATE:{end:%Y%m%d}'
    except OverflowError:
        return None


def _escape(value: str) -> str:
    return value.translate(str.maketrans({'\\': '\\\\', ';': '\\;', ',': '\\,', '\r': '', '\n': '\\n'}))


@router.get('/cal/export.ics')
def export_ics() -> Response:
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CampusOS//CampusCal//EN', 'CALSCALE:GREGORIAN']
    stamp = datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')
    for event in public_events():
        times = _times(event['starts_at'], event['ends_at'])
        if times is None:
            continue
        club, title = event['club_name'], event['title']
        summary = f'{title} ({club})' if club.strip() else title
        lines.extend([
            'BEGIN:VEVENT', 'UID:' + _escape(event['id']) + '@campusos.local', 'DTSTAMP:' + stamp,
            *times, 'SUMMARY:' + _escape(summary), 'LOCATION:' + _escape(event['location']),
            'DESCRIPTION:' + _escape(event['description']), 'END:VEVENT',
        ])
    lines.extend(['END:VCALENDAR', ''])
    return Response('\r\n'.join(lines), media_type='text/calendar',
                    headers={'Content-Disposition': 'attachment; filename="campuscal.ics"'})
