"""Serialize fresh customization admission with a matching withdrawal."""

from bt_contracts_core.errors import PublicError


async def lock_consent_scope(tx, request_id):
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
                     'orders-consent-request:' + str(request_id))


async def consent_withdrawn(tx, request_id, revision, buyer_id, brand_id):
    return await tx.fetchval('''SELECT EXISTS(SELECT 1 FROM l24_consent_withdrawals
        WHERE request_id=$1 AND request_revision=$2 AND buyer_id=$3 AND brand_id=$4)''',
        request_id, revision, buyer_id, brand_id)


async def require_consent_scope(tx, request_id, revision, buyer_id, brand_id):
    await lock_consent_scope(tx, request_id)
    if await consent_withdrawn(tx, request_id, revision, buyer_id, brand_id):
        raise PublicError('consent_withdrawn', 'Consent was withdrawn. This does not cancel an existing order.', status=409)
