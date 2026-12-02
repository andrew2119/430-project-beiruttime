"""A job held for a withdrawn consent says so on the business jobs list; every other hold keeps the incident wording."""
from pathlib import Path

from bt_runtime.modules import discover

MODULES = Path(__file__).resolve().parents[2]


def work_status():
    return next(m for m in discover(MODULES) if m.id.endswith('brand-assessment') or 'assessment' in m.id).load(
        'jobs.py:work_status')


def item(**changes):
    return {'held': True, 'custody': True, 'payment_state': 'paid_held', **changes}


def test_a_consent_hold_has_its_own_status():
    assert work_status()(item(hold_kind='consent_withdrawn')) == 'work_held_consent'


def test_every_other_hold_keeps_the_incident_status():
    for kind in ('loss', 'damage', 'material_change', None):
        assert work_status()(item(hold_kind=kind)) == 'work_held'
    assert work_status()({'held': True, 'custody': True, 'payment_state': 'paid_held'}) == 'work_held'


def test_a_job_that_is_not_held_is_not_affected():
    assert work_status()(item(held=False, hold_kind='consent_withdrawn')) == 'work_authorized'
