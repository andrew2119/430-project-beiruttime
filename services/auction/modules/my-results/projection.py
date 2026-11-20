"""Read-only current source projection. This module cannot allocate or release."""
from datetime import datetime, timezone

MAX_MINOR = 9_000_000_000_000_000


def project(source, authority):
    if (authority.get('allowed') is not True or authority.get('organization_id') is not None
            or source.get('buyer_id') != authority.get('actor_id')):
        raise PermissionError('denied')
    if source.get('source_revision') != authority.get('expected_source_revision'):
        raise ValueError('stale')
    for key in ('revision', 'source_revision'):
        if type(source.get(key)) is not int or source[key] < 1:
            raise ValueError('invalid_revision')
    for key in ('auction_id', 'watch_id', 'listing_id', 'buyer_id'):
        if not isinstance(source.get(key), str) or not 1 <= len(source[key]) <= 100:
            raise ValueError('invalid_reference')
    if (source.get('currency') != 'USD' or source.get('result_recorded') is not True
            or source.get('participated') is not True):
        raise ValueError('unavailable')
    instant = datetime.fromisoformat(source['ended_at'].replace('Z', '+00:00'))
    if instant.tzinfo is None or instant.utcoffset() != timezone.utc.utcoffset(instant):
        raise ValueError('invalid_instant')
    if type(source.get('is_demo')) is not bool:
        raise ValueError('missing_demo_fact')
    amount = source.get('final_minor')
    if amount is not None and (type(amount) is not int or not 1 <= amount <= MAX_MINOR):
        raise ValueError('invalid_minor_units')
    qualified = source.get('sale_qualified')
    if type(qualified) is not bool:
        raise ValueError('invalid_result')
    winner, order = source.get('winner_id'), source.get('order_id')
    financial = source.get('financial_state')
    if financial not in ('pending', 'unknown', 'unpaid', 'paid_held', 'released'):
        raise ValueError('invalid_financial_state')
    if not qualified:
        if winner is not None or order is not None or financial != 'pending':
            raise ValueError('inconsistent_no_sale')
        state = 'no_sale'
    else:
        if not isinstance(winner, str) or not winner or amount is None:
            raise ValueError('invalid_winner')
        if financial != 'pending' and (not isinstance(order, str) or not order):
            raise ValueError('missing_order')
        state = 'lost' if winner != source['buyer_id'] else (
            financial if financial in ('unpaid', 'released') else 'won')
    # A competing buyer never receives another buyer's order reference.
    own_order = order if winner == source['buyer_id'] else None
    return dict(is_demo=source['is_demo'], auction_id=source['auction_id'], watch_id=source['watch_id'],
                listing_id=source['listing_id'], buyer_id=source['buyer_id'], revision=source['revision'], state=state,
                currency='USD', final_minor=amount, ended_at=source['ended_at'],
                order_id=own_order, completed_sale=state == 'released',
                next_action='review_order' if own_order else
                'contact_support' if state == 'won' else 'view_auction')
