import importlib.util
from pathlib import Path
import pytest

ROOT = next(p for p in Path(__file__).resolve().parents if (p / 'services').is_dir())
spec = importlib.util.spec_from_file_location('results_v2', ROOT / 'services/auction/modules/my-results/projection.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def facts():
    return dict(is_demo=True, buyer_id='buyer-a', auction_id='auction-1', watch_id='watch-1', listing_id='listing-1',
                revision=2, source_revision=3, currency='USD', result_recorded=True,
                participated=True, ended_at='2030-01-01T00:00:00Z', final_minor=500000,
                sale_qualified=True, winner_id='buyer-a', order_id='order-1', financial_state='pending')


def authority():
    return dict(actor_id='buyer-a', organization_id=None, allowed=True, expected_source_revision=3)


@pytest.mark.parametrize('financial,state', [('pending','won'),('unknown','won'),('paid_held','won'),('unpaid','unpaid'),('released','released')])
def test_truthful_financial_outcomes(financial,state):
    result = module.project(dict(facts(), financial_state=financial), authority())
    assert result['state'] == state
    assert result['completed_sale'] == (state == 'released')
    assert 'maxima' not in result


def test_no_sale_and_other_winner_never_expose_order():
    result = module.project(dict(facts(), winner_id='buyer-b'), authority())
    assert result['state'] == 'lost' and result['order_id'] is None
    result = module.project(dict(facts(), sale_qualified=False, winner_id=None, order_id=None), authority())
    assert result['state'] == 'no_sale' and not result['completed_sale']


@pytest.mark.parametrize('change', [dict(actor_id='buyer-b'),dict(allowed=False),dict(organization_id='business')])
def test_current_scope_denies(change):
    with pytest.raises(PermissionError):
        module.project(facts(), dict(authority(), **change))


@pytest.mark.parametrize('change', [dict(source_revision=4),dict(result_recorded=False),dict(final_minor=True),dict(final_minor=float('inf')),dict(ended_at='2030-01-01T00:00:00'),dict(financial_state='released',order_id=None)])
def test_stale_missing_and_invalid_facts_fail_closed(change):
    with pytest.raises(ValueError):
        module.project(dict(facts(), **change), authority())


def test_duplicate_projection_is_pure():
    source = facts()
    assert module.project(source,authority()) == module.project(source,authority())
    assert source == facts()


def test_published_result_fixtures():
    import json
    cases = json.loads((ROOT / 'packages/contracts-auction/results/fixtures/current.v2.json').read_text())
    for case in cases:
        if case['case'] == 'success':
            assert module.project(case['source'],case['authority']) == case['response']['items'][0]
        elif case['case'] in ('denied','stale'):
            with pytest.raises(PermissionError if case['case'] == 'denied' else ValueError):
                module.project(case['source'],case['authority'])
        else:
            assert case['response']['state'] == 'unavailable' and not case['response']['items']
