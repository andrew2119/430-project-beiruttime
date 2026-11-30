"""A revisited public list asks whether it changed and gets 304 when it did not."""
import importlib.util
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel

spec = importlib.util.spec_from_file_location('discovery_list_validator', Path(__file__).parents[1] / 'validator.py')
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)


class Page(BaseModel):
    items: list[str]
    next_cursor: str | None
    server_time: str


def client(pages):
    app = FastAPI()

    @app.get('/list')
    async def listing(request: Request):
        return validator.validated_list(request, pages.pop(0))

    return TestClient(app)


def page(items, cursor='c1', moment='2026-11-30T10:05:00+00:00'):
    return Page(items=items, next_cursor=cursor, server_time=moment)


def test_unchanged_list_answers_not_modified_without_a_body():
    test = client([page(['a', 'b']), page(['a', 'b'], cursor='c2', moment='2026-11-30T10:40:00+00:00')])
    first = test.get('/list')
    assert first.status_code == 200 and first.json()['items'] == ['a', 'b']
    tag = first.headers['ETag']
    again = test.get('/list', headers={'If-None-Match': tag})
    assert again.status_code == 304 and again.content == b'' and again.headers['ETag'] == tag


def test_changed_list_answers_in_full_with_a_new_tag():
    test = client([page(['a']), page(['a', 'b'])])
    tag = test.get('/list').headers['ETag']
    changed = test.get('/list', headers={'If-None-Match': tag})
    assert changed.status_code == 200 and changed.json()['items'] == ['a', 'b'] and changed.headers['ETag'] != tag


def test_a_kept_copy_is_not_reused_past_the_hour():
    test = client([page(['a']), page(['a'], moment='2026-11-30T11:00:00+00:00')])
    tag = test.get('/list').headers['ETag']
    assert test.get('/list', headers={'If-None-Match': tag}).status_code == 200


def test_whether_more_pages_follow_is_part_of_the_list():
    assert validator.list_tag(page(['a']).model_dump()) != validator.list_tag(page(['a'], cursor=None).model_dump())


def test_a_read_without_a_validator_is_never_conditional():
    test = client([page(['a'])])
    plain = test.get('/list')
    assert plain.status_code == 200 and plain.headers['ETag'].startswith('"')


def test_the_tag_fits_what_the_gateway_passes_on():
    import re
    tag = validator.list_tag(page(['a']).model_dump())
    assert re.fullmatch(r'(?:W/)?"[\x21\x23-\x7e]{1,200}"', tag)
    assert validator.holds(f'"other", W/{tag}', tag) and validator.holds('*', tag) and not validator.holds('"other"', tag)
