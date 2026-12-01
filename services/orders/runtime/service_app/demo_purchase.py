"""One completed sample purchase for the demonstration's buyer, so the Lab can link a watch they own.

Run by hand on the demonstration Orders service, once its payment recovery operator is set:

    BT_DEMO_SEED=sample-accounts-only python -m service_app.demo_purchase

The buyer is the demonstration set's buyer and the seller its private seller. The watch is the buyer's own,
made for this purchase only and never listed, so no catalogue watch is taken and nobody else's order changes.
The purchase is written as a finished one: the simulated card payment held, then released to the seller,
which is what the watch-link step counts as ownership. Its money rows are immutable history, so it is never
removed; it stays a sample purchase of the sample buyer.

Run it as often as wanted: a second run finds the purchase and adds nothing. Linking the watch to one
customization request does not stop it being linked to another, so every tester signed in as the buyer can
link it.
"""
import argparse
import asyncio
import json
import sys
from datetime import datetime, timezone
from uuid import UUID

from . import bootstrap  # noqa: F401
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from .orders_kernel import audit
from .payment_notices import payments_operator

SAMPLE_SET = 'demo'
PRICE_MINOR = 35000
BUSINESS_FEE_MINOR = PRICE_MINOR * 5 // 100
LOCK = 'demo-purchase'


class Refused(Exception):
    pass


def sample_id(item: str) -> UUID:
    return demo_seed.seed_id(demo_seed.demo_key(SAMPLE_SET, 'purchase', item))


ORDER, WATCH, LISTING, QUOTE = sample_id('order'), sample_id('watch'), sample_id('listing'), sample_id('quote')
ATTEMPT, PAYMENT, RELEASE = sample_id('payment'), sample_id('payment-posting'), sample_id('release')


def answer(created: bool) -> dict:
    return {'order_id': str(ORDER), 'watch_id': str(WATCH), 'created': created}


async def run(pool) -> dict:
    """Make the purchase once, all of it or nothing, and answer it."""
    operator = payments_operator()
    buyer, seller = demo_seed.account(SAMPLE_SET, 'buyer').id, demo_seed.account(SAMPLE_SET, 'seller').id
    if operator is None or operator == buyer:
        raise Refused('Set BT_PAYMENT_RECOVERY_OPERATOR_ID on this service first.')
    async with db.unit_of_work(pool) as tx:
        await tx.execute('SELECT pg_advisory_xact_lock(hashtext($1))', LOCK)
        prior = await tx.fetchrow('SELECT buyer_id,state FROM l08_orders WHERE id=$1', ORDER)
        if prior:
            if (prior['buyer_id'], prior['state']) != (buyer, 'paid_held'):
                raise Refused('The sample purchase id is held by another order. Nothing was changed.')
            return answer(False)
        now = datetime.now(timezone.utc)
        await tx.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode,status,seller_type,
            auction_committed,is_demo) VALUES($1,$2,$3,1,'fixed','reserved','private',false,true)""",
            WATCH, LISTING, seller,
        )
        await tx.execute(
            """INSERT INTO l08_orders(id,watch_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline,
            listing_id,is_demo,order_kind,notified_at,payment_method)
            VALUES($1,$2,$3,$4,$5,'awaiting_payment','USD',$6,$7,$8,true,'sale',$7,'card')""",
            ORDER, WATCH, buyer, seller, QUOTE, PRICE_MINOR, now, LISTING,
        )
        await tx.execute(
            """INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
            VALUES($1,$2,1,1,'private',$3::jsonb)""",
            ORDER, QUOTE, json.dumps({'price_minor': PRICE_MINOR, 'buyer_fee_minor': 0, 'shipping_minor': 0,
                                      'tax_minor': 0}),
        )
        await tx.execute('INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                         ORDER, operator)
        # The simulated card payment, held: the attempt, its balanced entries and the paid order together.
        await tx.execute(
            """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,
            route,reference,state,sequence) VALUES($1,$2,$3,$4,1,'USD',$5,'card',$6,'confirmed',1)""",
            ATTEMPT, ORDER, buyer, QUOTE, PRICE_MINOR, 'SIM-' + str(ATTEMPT),
        )
        await tx.execute(
            """INSERT INTO l13_journal_postings(id,order_id,attempt_id,currency,total_minor)
            VALUES($1,$2,$3,'USD',$4)""",
            PAYMENT, ORDER, ATTEMPT, PRICE_MINOR,
        )
        await tx.executemany(
            'INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
            [(PAYMENT, 'simulated_clearing', PRICE_MINOR), (PAYMENT, 'buyer_held', -PRICE_MINOR)],
        )
        await tx.execute("UPDATE l08_orders SET state='paid_held',revision=revision+1 WHERE id=$1", ORDER)
        # The held money released to the seller, confirmed and posted: the purchase is complete.
        await tx.execute(
            """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,sequence,
            revision,next_actor) VALUES($1,$2,'release',$3::jsonb,'{}'::jsonb,$4,0,'confirmed',1,2,$5)""",
            RELEASE, ORDER, json.dumps({'release_amounts': {
                'transfer_minor': PRICE_MINOR - BUSINESS_FEE_MINOR, 'business_fee_minor': BUSINESS_FEE_MINOR}}),
            PRICE_MINOR, operator,
        )
        await tx.execute(
            """INSERT INTO l13_journal_postings(id,order_id,movement_id,currency,total_minor)
            VALUES($1,$2,$1,'USD',$3)""",
            RELEASE, ORDER, PRICE_MINOR,
        )
        await tx.executemany(
            'INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
            [(RELEASE, 'buyer_held', PRICE_MINOR), (RELEASE, 'simulated_clearing', -PRICE_MINOR)],
        )
        await audit(tx, ORDER, 'service:demo-seed', 'demo-purchase',
                    'Sample purchase completed for the demonstration', 2)
    return answer(True)


async def main(arguments) -> int:
    if not demo_seed.enabled():
        print(f'The sample purchase is only for the demonstration: set {demo_seed.SWITCH}={demo_seed.SWITCH_VALUE}.',
              file=sys.stderr)
        return 2
    try:
        pool = await db.create_pool(Settings().database_url)
        try:
            made = await run(pool)
        finally:
            await pool.close()
    except Refused as refusal:
        print(str(refusal), file=sys.stderr)
        return 2
    print(json.dumps(made, indent=2))
    return 0


if __name__ == '__main__':
    argparse.ArgumentParser(prog='python -m service_app.demo_purchase').parse_args()
    sys.exit(asyncio.run(main(argparse.Namespace())))
