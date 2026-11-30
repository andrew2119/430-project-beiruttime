"""Current evidence predicates shared by intake consumers."""
from datetime import datetime


def diagnostic_opening_allowed(*, receipt, watch_id, watch_revision, organization_id,
                               incident_revision, now: datetime, assigned, permission,
                               opening_permission, fee_acknowledged, no_polish_acknowledged):
    return bool(assigned and permission and opening_permission and fee_acknowledged
        and no_polish_acknowledged and receipt and receipt['watch_id'] == watch_id
        and receipt['watch_revision'] == watch_revision
        and receipt['organization_id'] == organization_id
        and receipt['incident_revision'] == incident_revision
        and receipt['current'] is True and receipt['received_at'] <= now)


def execution_allowed(*, accepted_scope_revision, current_scope_revision, custody_current,
                      payment, buyer_id, order_id, watch_id, quote_id, quote_revision, total_minor):
    return bool(type(accepted_scope_revision) is int and accepted_scope_revision > 0
        and type(current_scope_revision) is int and current_scope_revision > 0
        and accepted_scope_revision == current_scope_revision and custody_current
        and payment and payment.get('state') == 'paid_held'
        and payment.get('order_kind') == 'job'
        and all(payment[k] == v for k, v in {
            'buyer_id': buyer_id, 'order_id': order_id, 'watch_id': watch_id,
            'quote_id': quote_id, 'quote_revision': quote_revision,
            'currency': 'USD', 'total_minor': total_minor}.items()))
