"""Staff reopening a brand request whose quote was already sent see that quote, never a second send."""
import importlib
import json
from datetime import datetime, timedelta, timezone
from uuid import uuid4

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
