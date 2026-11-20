from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import pytest

ROOT = next(p for p in Path(__file__).resolve().parents if (p / 'services').is_dir())
spec = importlib.util.spec_from_file_location('proxy_v2', ROOT / 'services/auction/modules/proxy/proxy.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
calculate = module.calculate_v2


def initial():
    return dict(opening_minor=400000, current_minor=400000, leader_id=None,
                sequence=0, increment_bands=[dict(from_minor=0, step_minor=10000)], maxima=[])


def bid(state, buyer, amount, kind='maximum'):
    sequence = state['sequence'] + 1
    result = calculate(state, dict(kind=kind, bidder_id=buyer, amount_minor=amount, sequence=sequence))
    return dict(state, **result, sequence=sequence)


@pytest.mark.parametrize('challenge', [445000, 450000])
def test_insufficient_full_step_displaces_maximum(challenge):
    state = bid(bid(initial(), 'maya', 450000), 'rami', 420000, 'manual')
    assert state['current_minor'] == 430000
    result = bid(state, 'rami', challenge, 'manual')
    assert result['leader_id'] == 'rami'
    assert result['current_minor'] == challenge
    assert len(result['bids']) == 1
    assert next(m for m in result['maxima'] if m['bidder_id'] == 'maya')['active'] is False


def test_later_equal_maximum_wins_without_equal_public_row():
    result = bid(bid(initial(), 'leila', 450000), 'sami', 450000)
    assert result['leader_id'] == 'sami'
    assert result['bids'] == [dict(bidder_id='sami', amount_minor=450000, automatic=True)]


def test_inactive_ceiling_never_returns_by_sorting_or_manual_bid():
    state = bid(bid(initial(), 'maya', 450000), 'rami', 445000, 'manual')
    # A higher inactive ceiling is never consulted as a competitor.
    state['maxima'].append(dict(bidder_id='old', amount_minor=900000, sequence=3, active=False))
    state['sequence'] = 3
    result = bid(state, 'third', 460000, 'manual')
    assert result['leader_id'] == 'third'
    assert len(result['bids']) == 1
    result = bid(result, 'old', 480000, 'manual')
    assert not next(m for m in result['maxima'] if m['bidder_id'] == 'old')['active']
    result = bid(result, 'fourth', 500000, 'manual')
    assert result['leader_id'] == 'fourth'
    result = bid(result, 'old', 910000)
    assert next(m for m in result['maxima'] if m['bidder_id'] == 'old')['active']


def test_ceiling_raise_is_private_and_inputs_unchanged():
    state = bid(initial(), 'maya', 450000)
    before = deepcopy(state)
    result = bid(state, 'maya', 460000)
    assert state == before
    assert result['current_minor'] == 400000
    assert result['bids'] == []


@pytest.mark.parametrize('challenge,price', [(419999,429999),(420000,440000),(420001,440001)])
def test_challenger_band_before_equal_after(challenge, price):
    state = initial()
    state['increment_bands'].append(dict(from_minor=420000, step_minor=20000))
    result = bid(bid(state, 'maya', 500000), 'rami', challenge, 'manual')
    assert result['current_minor'] == price
    assert all(set(row) == {'bidder_id','amount_minor','automatic'} for row in result['bids'])


@pytest.mark.parametrize('amount', [True, 1.2, float('inf'), '450000', -1, 0, module.MAX_MINOR+1])
def test_exact_money_only(amount):
    with pytest.raises(ValueError):
        bid(initial(), 'maya', amount)


def test_raise_only_and_minimum():
    state = bid(initial(), 'maya', 450000)
    for owner, amount in [('maya',450000), ('maya',440000), ('rami',409999)]:
        with pytest.raises(ValueError):
            bid(state, owner, amount)


def test_fixture_and_invalid_active_owner():
    case = json.loads((ROOT / 'packages/contracts-auction/proxy/fixtures/competition.v2.json').read_text())
    assert calculate(case['state'], case['command']) == case['result']
    case['state']['maxima'][1]['active'] = True
    with pytest.raises(ValueError):
        calculate(case['state'], case['command'])


def test_required_outbid_recipients_exclude_ceiling_only_raise():
    state = bid(initial(), 'maya', 450000)
    command = dict(kind='manual',bidder_id='rami',amount_minor=420000,sequence=2)
    result = calculate(state,command)
    assert module.outbid_recipients_v2(state,command,result) == ['rami']
    command.update(amount_minor=450000)
    result = calculate(state,command)
    assert module.outbid_recipients_v2(state,command,result) == ['maya']
    command.update(kind='maximum',bidder_id='maya',amount_minor=460000)
    assert module.outbid_recipients_v2(state,command,calculate(state,command)) == []
