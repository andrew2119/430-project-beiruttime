"""One clearly sample passport for one sample watch. Run by hand on the demo only, never on live.

It refuses unless the command itself says BT_ENVIRONMENT=demo. BT_SAMPLE_LISTING_ID names the sample
listing; BT_PASSPORT_PRIVATE_KEY must hold the demo key.
"""
import os
from datetime import datetime, timezone
from uuid import NAMESPACE_URL, UUID, uuid5

import asyncpg
from bt_contracts.trust.passports.v1 import SAMPLE_ISSUER_ID, Summary

from .signing import encode, public_bytes, sign, signing_key


async def seed(settings):
    if os.getenv('BT_ENVIRONMENT') != 'demo':
        raise RuntimeError('The sample passport is for the demo only: BT_ENVIRONMENT must be demo')
    watch = UUID(os.environ['BT_SAMPLE_LISTING_ID'])
    key = signing_key()
    if key is None:
        raise RuntimeError('BT_PASSPORT_PRIVATE_KEY must be set to the demo passport key')
    now = datetime.now(timezone.utc).replace(microsecond=0)

    def named(part):
        return uuid5(NAMESPACE_URL, f'beirut-time.passports.sample.{part}.{watch}')

    document = sign(key, Summary(
        passport_id=named('passport'), issuer_id=SAMPLE_ISSUER_ID, inspected_at=now, issued_at=now,
        scope='independent_private_sale_inspection', watch_reference=named('reference'),
        inspected_revision=1, claim='historical_inspection_summary_only'))
    db = await asyncpg.connect(settings.database_url, timeout=5)
    try:
        async with db.transaction():
            await db.execute("SELECT pg_advisory_xact_lock(hashtext('l20.passports.sample'))")
            if await db.fetchval(
                    "SELECT 1 FROM l20_passports WHERE actor_id='demo-sample' AND watch_id IS DISTINCT FROM $1",
                    str(watch)):
                raise RuntimeError('A sample passport already exists for another watch')
            await db.execute(
                'INSERT INTO l20_passports(operation_id,actor_id,request,inspection_id,passport_id,bindings,'
                "document,watch_id,key_id,public_key) VALUES($1,'demo-sample',$2,$3,$4,'{}',$5,$6,$7,$8) "
                'ON CONFLICT (operation_id) DO NOTHING',
                str(named('operation')), '{"source":"demo-sample"}', str(named('inspection')),
                str(document.summary.passport_id), document.model_dump_json(), str(watch),
                str(document.key_id), encode(public_bytes(key)))
    finally:
        await db.close()
