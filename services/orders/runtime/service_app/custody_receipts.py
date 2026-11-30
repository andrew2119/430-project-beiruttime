"""Resolve an actual receipt independently of later custody revisions."""

from datetime import datetime, timedelta
from uuid import NAMESPACE_URL, UUID, uuid5

from service_app.orders_kernel import decoded


async def operation(tx, order_id, operation_id, *, require_origin=False):
    if not operation_id:
        return None
    source = 'l24_custody_operations'
    if require_origin:
        source += ' JOIN l24_custody_origins USING (operation_id)'
    result = await tx.fetchval(
        f'SELECT result FROM {source} WHERE order_id=$1 AND operation_id=$2',
        str(order_id), str(operation_id),
    )
    return decoded(result) if result else None


async def receipt(tx, order_id, watch_id, custody, *, require_origin=False):
    if not custody or custody.get('held'):
        return None
    return await retained_receipt(tx, order_id, watch_id, custody, require_origin=require_origin)


async def retained_receipt(tx, order_id, watch_id, custody, *, require_origin=False):
    """Resolve the signed handoff retained by the custody record, including during a hold."""
    if not custody or custody.get('watch_id') != str(watch_id):
        return None
    receipt_id = custody.get('receipt_id')
    actual = await operation(tx, order_id, receipt_id, require_origin=require_origin)
    if (actual and actual.get('receipt_id') == receipt_id and not actual.get('held')
            and actual.get('watch_id') == str(watch_id) and actual.get('last_receipt_at')
            and actual.get('from_actor') and actual.get('to_actor') == actual.get('custodian')
            and actual.get('to_actor') != actual['from_actor']
            and actual['revision'] <= custody['revision']):
        return actual
    return None


def accepted_receipt_deadline(actual, minimum_hours):
    """Validate the complete window retained by the immutable buyer handoff."""
    hours = actual.get('accepted_window_hours')
    if type(hours) is not int or not minimum_hours <= hours <= 8760:
        return None
    try:
        received_at = datetime.fromisoformat(actual['last_receipt_at'])
    except (KeyError, TypeError, ValueError):
        return None
    if received_at.utcoffset() is None:
        return None
    deadline = received_at + timedelta(hours=hours)
    return deadline if actual.get('dispute_deadline') == deadline.isoformat() else None


def matches_retained_policy(actual, current, policy_revision):
    """Require the original handoff and current custody to bind the accepted policy."""
    return type(policy_revision) is int and policy_revision > 0 and all(
        type(record.get('policy_revision')) is int and record['policy_revision'] == policy_revision
        for record in (actual, current)
    )


async def retained_policy_revision(tx, order_id, snapshot):
    revision = snapshot.get('policy_revision')
    if revision is None and isinstance(snapshot.get('policy'), dict):
        revision = snapshot['policy'].get('revision')
    if revision is None:
        # Earlier typed jobs retained their policy in the immutable allocation binding.
        binding = decoded(await tx.fetchval('SELECT binding FROM l13_job_bindings WHERE order_id=$1', order_id))
        if binding is not None:
            return binding.get('policy_revision')
    return revision


def journal_source_id(order_id, operation_id):
    """Keep existing UUID references and map opaque custody keys to stable UUIDs."""
    try:
        return UUID(operation_id)
    except ValueError:
        return uuid5(NAMESPACE_URL, f'orders/custody/{order_id}/{operation_id}')


async def journal_source(tx, order_id, source_id, revision):
    result = await tx.fetchval(
        'SELECT result FROM l24_custody_operations WHERE order_id=$1 AND revision=$2',
        str(order_id), revision,
    )
    if result:
        actual = decoded(result)
        receipt_id = actual.get('receipt_id')
        if (receipt_id and actual.get('operation_id') == receipt_id
                and str(journal_source_id(order_id, receipt_id)) == source_id):
            return actual
    return None


def buyer_handoff_recipient(actual, current, buyer_id):
    """Identify the authorized final recipient retained by the custody command."""
    if (not actual or not current or current.get('state') != 'received'
            or actual.get('state') != 'received'):
        return None
    recipient = actual.get('to_actor')
    if not isinstance(recipient, str) or not recipient or recipient != current.get('custodian'):
        return None
    if recipient != str(buyer_id):
        proof = actual.get('proof') or {}
        if (proof.get('source') != 'approved_proof' or proof.get('signed_handoff') is not True
                or proof.get('recipient') != recipient):
            return None
    try:
        return UUID(recipient)
    except ValueError:
        return recipient
