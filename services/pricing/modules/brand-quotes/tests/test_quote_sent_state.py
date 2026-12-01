"""Staff reopening a brand request whose quote was already sent see that quote, never a second send."""
import asyncio
import importlib
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

routes = importlib.import_module('modules.brand-quotes.routes')

NOW = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
BINDING = {'source_id': str(uuid4()), 'source_revision': 1, 'assessment_id': str(uuid4()), 'assessment_revision': 1}


def quote(state, *, expires_in=timedelta(minutes=10), **changed):
    snapshot = {**BINDING, **changed, 'currency': 'USD'}
    return {'id': uuid4(), 'revision': 1, 'state': state, 'expires_at': NOW + expires_in, 'snapshot': json.dumps(snapshot)}


def test_staff_reopening_a_sent_quote_see_it_awaiting_the_customer():
    row = quote('issued')
    assert routes.standing_quote(row, BINDING, NOW) == {
        'id': str(row['id']), 'revision': 1, 'state': 'issued', 'expires_at': row['expires_at'].isoformat()}


def test_staff_reopening_an_accepted_quote_see_it_accepted():
    row = quote('accepted', expires_in=-timedelta(hours=1))
    assert routes.standing_quote(row, BINDING, NOW) == {'id': str(row['id']), 'revision': 1, 'state': 'accepted', 'expires_at': None}


@pytest.mark.parametrize('row', [
    None,
    quote('issued', expires_in=-timedelta(seconds=1)),
    quote('superseded'),
    quote('declined_return_held'),
    quote('issued', assessment_revision=2),
    quote('accepted', source_revision=2),
])
def test_a_lapsed_quote_or_one_for_another_assessment_leaves_a_new_quote_open(row):
    assert routes.standing_quote(row, BINDING, NOW) is None


class _Tx:
    def __init__(self, row):
        self.row, self.reads = row, []

    async def fetchrow(self, sql, *args):
        self.reads.append(args)
        return self.row

    async def fetchval(self, sql, *args):
        return NOW


class _Pool:
    def __init__(self, tx):
        self.tx = tx

    def acquire(self):
        tx = self.tx

        class Held:
            async def __aenter__(self):
                return tx

            async def __aexit__(self, *exc):
                return False

        return Held()


@pytest.mark.parametrize('row,expected', [
    (quote('issued'), 'issued'),
    (quote('accepted'), 'accepted'),
    (None, None),
])
def test_the_quote_context_route_tells_staff_which_quote_already_stands(monkeypatch, row, expected):
    org = uuid4()

    async def recorded(*args, **kwargs):
        return None

    async def source(request, kind, binding):
        return {'organization_id': str(org), 'currency': 'USD', 'lines': [], 'diagnosis': 'Service needed'}

    monkeypatch.setattr(routes, 'record_access', recorded)
    monkeypatch.setattr(routes, 'current_source', source)
    monkeypatch.setattr(routes, 'require_scope', lambda *args, **kwargs: None)
    endpoint = next(route.endpoint for route in routes.build_router().routes if route.path.endswith('/context'))
    tx = _Tx(row)
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(pool=_Pool(tx))))
    staff = SimpleNamespace(actor=SimpleNamespace(organization_id=org))
    body = asyncio.run(endpoint(
        source_id=UUID(BINDING['source_id']), source_revision=1,
        assessment_id=UUID(BINDING['assessment_id']), assessment_revision=1,
        request=request, p=staff))
    assert (body['current_quote'] or {}).get('state') == expected
    assert tx.reads == [('brand', UUID(BINDING['source_id']), org)]
