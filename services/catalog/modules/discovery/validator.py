"""A public list says "nothing changed" (304) when the caller already holds what it would answer.

The tag is a hash of what the list shows. The answer time is left out, and so is the
next-page cursor, which stamps the moment it was made: both change on every call even
when the list does not. A cursor stays usable for a day, so the tag also carries the
hour of the answer: a kept copy is reused for an hour at most, and its cursor is
never near the end of its day.
"""
import hashlib
import json

from fastapi import Request, Response
from fastapi.responses import JSONResponse

MOMENT_FIELDS = ('server_time', 'next_cursor')


def list_tag(body: dict) -> str:
    shown = {key: value for key, value in body.items() if key not in MOMENT_FIELDS}
    shown['has_next'] = body.get('next_cursor') is not None
    shown['hour'] = str(body.get('server_time', ''))[:13]
    raw = json.dumps(shown, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
    return '"' + hashlib.sha256(raw).hexdigest()[:40] + '"'


def holds(header: str | None, tag: str) -> bool:
    if not header:
        return False
    return any(part.strip() == '*' or part.strip().removeprefix('W/') == tag for part in header.split(','))


def validated_list(request: Request, page) -> Response:
    body = page.model_dump(mode='json', by_alias=True)
    tag = list_tag(body)
    if holds(request.headers.get('If-None-Match'), tag):
        return Response(status_code=304, headers={'ETag': tag})
    return JSONResponse(body, headers={'ETag': tag})
