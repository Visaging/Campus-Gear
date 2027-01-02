"""CUIMS WebForms and dashboard requests, confined to a single HTTPS origin."""
from base64 import b64encode
from dataclasses import dataclass
from html.parser import HTMLParser
import logging
from urllib.parse import urljoin, urlsplit

import requests
from fastapi import HTTPException

from .portal_parsing import DashboardIdentityMismatch, dashboard, report_meta, report_rows

_log = logging.getLogger(__name__)
_ORIGIN = 'https://students.cuchd.in'
_LOGIN = _ORIGIN + '/Login.aspx'
_LANDING = '/LandingPage.aspx'
_STUDENT_HOME = '/StudentHome.aspx'
_ATTENDANCE = '/frmStudentCourseWiseAttendanceSummary.aspx'
_SUMMARY = _ORIGIN + _ATTENDANCE + '?type=etgkYfqBdH1fSfc255iYGw=='


def _invalid_response(stage='captcha', reason='unexpected_page'):
    # Only fixed categories and numeric HTTP status codes. Never log URLs, bodies or exceptions.
    _log.warning('cuims_response_failed stage=%s reason=%s', stage, reason)
    return HTTPException(502, 'CUIMS returned an unexpected response. Please try again.')


def _resolve(base, target, stage='captcha'):
    try:
        if not target or '\\' in target or any(ord(c) < 32 for c in target):
            raise _invalid_response(stage, 'invalid_target')
        url = urljoin(base, target)
        parts = urlsplit(url)
        if parts.scheme != 'https' or parts.netloc != 'students.cuchd.in':
            raise _invalid_response(stage, 'invalid_target')
        return url
    except ValueError:
        raise _invalid_response(stage, 'invalid_target') from None


def _request(session, url, *, stage='captcha', referer=None, form=None, data=None, limit=4_000_000):
    """Check each hop before sending it. Never replay a POST body on a redirect."""
    url = _resolve(_ORIGIN, url, stage)
    try:
        for _ in range(5):
            post = form is not None or data is not None
            headers = {'Referer': referer} if referer else {}
            if post:
                headers['Origin'] = _ORIGIN
            if data is not None:
                headers['Content-Type'] = 'application/json; charset=utf-8'
            with session.request('POST' if post else 'GET', url, headers=headers, data=form, json=data,
                                 allow_redirects=False, timeout=(5, 15), stream=True) as response:
                status = response.status_code
                if status in (301, 302, 303, 307, 308):
                    if post and status in (307, 308):
                        raise _invalid_response(stage, 'post_redirect')
                    url = _resolve(url, response.headers.get('Location'), stage)
                    form = data = None
                    continue
                if not 200 <= status < 300:
                    raise _invalid_response(stage, f'http_{status}')
                content = bytearray()
                for chunk in response.iter_content(64 * 1024):
                    if len(content) + len(chunk) > limit:
                        raise _invalid_response(stage, 'oversize')
                    content.extend(chunk)
                return url, bytes(content)
    except (requests.RequestException, ValueError, OSError):
        # Requests errors can contain a URL with private query parameters.
        _log.warning('cuims_response_failed stage=%s reason=transport', stage)
        raise HTTPException(502, 'Could not reach CUIMS. Please try again.') from None
    raise _invalid_response(stage, 'redirect_limit')


class _LoginForm(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.action = self.image = ''
        self.fields = {}
        self.has_password = False
        self.feed(html)
        self.close()
        if not self.fields.get('__VIEWSTATE'):
            raise _invalid_response()

    def handle_starttag(self, tag, attrs):
        attr = dict(attrs)
        if tag == 'form' and not self.action:
            self.action = (attr.get('action') or '').strip()
        elif tag == 'input':
            name = attr.get('name') or ''
            if name == 'txtLoginPassword':
                self.has_password = True
            if name.startswith('__') or name in ('hfcurrentbackground', 'hfdata'):
                self.fields[name] = attr.get('value') or ''
        elif tag == 'img' and (attr.get('id') or '').lower() == 'imgcaptcha':
            self.image = attr.get('src') or ''

    def target(self, page_url):
        target = _resolve(page_url, self.action or page_url)
        if urlsplit(target).path.lower() not in ('/login.aspx', urlsplit(page_url).path.lower()):
            raise _invalid_response()
        return target


def _image_url(image):
    if image.startswith(b'\xff\xd8\xff'):
        fmt = 'jpeg'
    elif image.startswith(b'\x89PNG'):
        fmt = 'png'
    elif image.startswith(b'GIF8'):
        fmt = 'gif'
    elif image.startswith(b'RIFF') and image[8:12] == b'WEBP':
        fmt = 'webp'
    else:
        raise _invalid_response()
    return 'data:image/' + fmt + ';base64,' + b64encode(image).decode('ascii')


@dataclass(repr=False)
class Challenge:
    session: requests.Session
    action: str
    referer: str
    fields: dict[str, str]


def stage(session, portal_id):
    session.trust_env = False  # Do not attach local .netrc credentials or proxy settings.
    session.headers['User-Agent'] = 'CampusGear/1.0 (interactive student login)'
    first_url, page = _request(session, _LOGIN)
    first = _LoginForm(page.decode('utf-8', errors='replace'))
    second_url, page = _request(session, first.target(first_url), referer=first_url,
                                form={**first.fields, 'txtUserId': portal_id, 'btnNext': 'NEXT'})
    second = _LoginForm(page.decode('utf-8', errors='replace'))
    if not second.has_password or not second.image:
        raise HTTPException(400, 'CUIMS did not present a CAPTCHA. Check your user ID and reconnect.')
    # Keep the percent-encoded query from the form, not the unencoded redirect URL.
    action = second.target(second_url)
    _, image = _request(session, _resolve(second_url, second.image), referer=second_url, limit=1_000_000)
    return Challenge(session, action, second_url, second.fields), _image_url(image)


def _on_login(html):
    return 'txtLoginPassword' in html or 'txtUserId' in html


def _dashboard(session, landing_url, landing_html, portal_id, *, legacy_landing):
    if legacy_landing:
        init_url = _ORIGIN + _LANDING + '/ShowLandingPage'
        final, _ = _request(session, init_url, stage='initialization', referer=landing_url, data={})
        if final != init_url:
            raise _invalid_response('initialization')
    page_url, page = _request(session, _SUMMARY, stage='summary', referer=landing_url)
    html = page.decode('utf-8', errors='replace')
    if urlsplit(page_url).path.lower() != _ATTENDANCE.lower() or _on_login(html):
        raise _invalid_response('summary')
    report_id, term = report_meta(html)
    rows = []
    if report_id and term:
        report_url = _ORIGIN + _ATTENDANCE + '/GetReport'
        final, body = _request(session, report_url, stage='report', referer=page_url,
                               data={'UID': report_id, 'Session': term})
        if final != report_url:
            raise _invalid_response('report')
        try:
            rows = report_rows(body.decode('utf-8-sig'), strict=True)
        except ValueError:
            raise _invalid_response('report', 'invalid_format') from None
    try:
        result, avatar = dashboard(html, rows, portal_id, landing_html, allow_landing_tables=legacy_landing)
    except DashboardIdentityMismatch:
        raise _invalid_response('dashboard', 'identity_mismatch') from None
    except ValueError:
        raise _invalid_response('dashboard', 'invalid_rows') from None
    if not result['records'] and not (report_id and term):
        raise _invalid_response('summary', 'unconfirmed')
    return result, avatar


def submit(challenge: Challenge, portal_id: str, password: str, answer: str):
    """Exactly one password POST, after the student supplies the CAPTCHA answer."""
    form = {'__EVENTTARGET': '', '__EVENTARGUMENT': '', '__VIEWSTATEGENERATOR': '',
            'hfcurrentbackground': '', 'hfdata': '', **challenge.fields,
            'txtLoginPassword': password, 'txtcaptcha': answer, 'btnLogin': 'LOGIN'}
    url, page = _request(challenge.session, challenge.action, stage='login', referer=challenge.referer, form=form)
    html = page.decode('utf-8', errors='replace')
    path = urlsplit(url).path.lower()
    if path == '/login.aspx' or _on_login(html):
        return None
    if path not in (_LANDING.lower(), _STUDENT_HOME.lower()):
        raise _invalid_response('login')
    return _dashboard(challenge.session, url, html, portal_id, legacy_landing=path == _LANDING.lower())
