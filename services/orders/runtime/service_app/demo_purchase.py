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
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from . import bootstrap  # noqa: F401
from bt_contracts.orders.journal.v2 import AcceptedMoney, percentage
from bt_contracts.orders.journal.v3 import Movement, ReleaseAmounts, SavedSimulatedRecipient
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module
from .orders_kernel import audit
from .payment_notices import payments_operator
from .retained_money import retained_money

SAMPLE_SET = 'demo'
PRICE_MINOR = 35000
LOCK = 'demo-purchase'


def entries(row) -> list:
    """The release is posted by the journal's own rule, so the books match what the seller's views read."""
    return Module(
        id='L13.journal', root=Path(os.environ.get('BT_MODULES_PATH', '/app/modules')) / 'journal',
        routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
    ).load('movements.py:entries')(row)


class Refused(Exception):
    pass


def sample_id(item: str) -> UUID:
    return demo_seed.seed_id(demo_seed.demo_key(SAMPLE_SET, 'purchase', item))


ORDER, WATCH, LISTING, QUOTE = sample_id('order'), sample_id('watch'), sample_id('listing'), sample_id('quote')
ATTEMPT, PAYMENT, RELEASE = sample_id('payment'), sample_id('payment-posting'), sample_id('release')
RECEIPT = sample_id('receipt')


def sale_money(buyer: UUID) -> tuple[dict, AcceptedMoney]:
    """The accepted money of a private sale at the demo price, checked by the product's own policy."""
    buyer_fee, commission = percentage(PRICE_MINOR, 300), percentage(PRICE_MINOR, 500)
    snapshot = {
        'id': str(QUOTE), 'revision': 1, 'owner_id': str(buyer), 'currency': 'USD', 'purpose': 'purchase',
        'price_minor': PRICE_MINOR, 'buyer_fee_minor': buyer_fee, 'seller_commission_minor': commission,
        'seller_net_minor': PRICE_MINOR - commission, 'shipping_minor': 0, 'tax_minor': 0,
        'payable_minor': PRICE_MINOR + buyer_fee,
    }
    return snapshot, AcceptedMoney.model_validate(retained_money(snapshot, 'sale'))


def answer(created: bool) -> dict:
    return {'order_id': str(ORDER), 'watch_id': str(WATCH), 'created': created}


async def post_release(tx, *, order, watch, seller, organization, quote, money, total, revision, operator, release, receipt,
                       quote_revision=1):
    """Writes the release of a held sale to its seller, inside the caller's unit of work, as the release step does:
    the full request, the accepted money, the seller fee, then the confirmed posting with its balanced entries."""
    # The held money released to the seller, as the release step writes it: the full request, the accepted
    # money, the seller fee, then the confirmed posting. The purchase is complete.
    recipient = uuid5(NAMESPACE_URL, 'bt:payout-recipient:' + f'{seller}:-')
    fee, buyer_fee = money.seller_commission_minor, money.buyer_fee_minor
    movement = Movement(
        operation_id=release, order_id=order, watch_id=watch, actor_id=operator, organization_id=organization,
        expected_revision=revision, quote_id=quote, quote_revision=quote_revision, source_id=receipt, source_revision=1,
        kind='release', amount_minor=total, recipient_id=seller,
        destination=SavedSimulatedRecipient(id=recipient, owner_id=seller, organization_id=organization, revision=1,
                                            route='whish', reference='SIM-RECIPIENT-' + str(recipient)),
        release_amounts=ReleaseAmounts(
            gross_minor=total, business_fee_minor=fee, buyer_fee_minor=buyer_fee,
            shipping_minor=money.shipping_minor, tax_minor=money.tax_minor,
            transfer_minor=total - fee - buyer_fee - money.shipping_minor - money.tax_minor))
    row = await tx.fetchrow(
        """INSERT INTO l13_money_operations(id,order_id,kind,request,money,amount_minor,fee_minor,state,sequence,
        revision,next_actor) VALUES($1,$2,'release',$3::jsonb,$4::jsonb,$5,$6,'confirmed',1,2,$7) RETURNING *""",
        release, order, movement.model_dump_json(), money.model_dump_json(), total, fee, operator,
    )
    await tx.execute('UPDATE l08_orders SET financial_revision=financial_revision+1 WHERE id=$1', order)
    await tx.execute(
        """INSERT INTO l13_journal_postings(id,order_id,movement_id,currency,total_minor)
        VALUES($1,$2,$1,'USD',$3)""",
        release, order, total,
    )
    await tx.executemany(
        'INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
        [(release, account, value) for account, value in entries(row)],
    )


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
        snapshot, money = sale_money(buyer)
        total = money.payable_minor
        await tx.execute(
            """INSERT INTO l08_watches(id,listing_id,seller_id,listing_revision,sale_mode,status,seller_type,
            auction_committed,is_demo) VALUES($1,$2,$3,1,'fixed','reserved','private',false,true)""",
            WATCH, LISTING, seller,
        )
        await tx.execute(
            """INSERT INTO l08_orders(id,watch_id,buyer_id,seller_id,quote_id,state,currency,total_minor,deadline,
            listing_id,is_demo,order_kind,notified_at,payment_method)
            VALUES($1,$2,$3,$4,$5,'awaiting_payment','USD',$6,$7,$8,true,'sale',$7,'card')""",
            ORDER, WATCH, buyer, seller, QUOTE, total, now, LISTING,
        )
        await tx.execute(
            """INSERT INTO l13_order_quotes(order_id,quote_id,quote_revision,listing_revision,seller_type,snapshot)
            VALUES($1,$2,1,1,'private',$3::jsonb)""",
            ORDER, QUOTE, json.dumps(snapshot),
        )
        await tx.execute('INSERT INTO l13_payment_recovery_assignments(order_id,operator_id) VALUES($1,$2)',
                         ORDER, operator)
        # The simulated card payment, held: the attempt, its balanced entries and the paid order together.
        await tx.execute(
            """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,
            route,reference,state,sequence) VALUES($1,$2,$3,$4,1,'USD',$5,'card',$6,'confirmed',1)""",
            ATTEMPT, ORDER, buyer, QUOTE, total, 'SIM-' + str(ATTEMPT),
        )
        await tx.execute(
            """INSERT INTO l13_journal_postings(id,order_id,attempt_id,currency,total_minor)
            VALUES($1,$2,$3,'USD',$4)""",
            PAYMENT, ORDER, ATTEMPT, total,
        )
        await tx.executemany(
            'INSERT INTO l13_journal_entries(group_id,account,amount_minor) VALUES($1,$2,$3)',
            [(PAYMENT, 'simulated_clearing', total), (PAYMENT, 'buyer_held', -total)],
        )
        revision = await tx.fetchval(
            "UPDATE l08_orders SET state='paid_held',revision=revision+1 WHERE id=$1 RETURNING revision", ORDER)
        await post_release(tx, order=ORDER, watch=WATCH, seller=seller, organization=None, quote=QUOTE, money=money,
                           total=total, revision=revision, operator=operator, release=RELEASE, receipt=RECEIPT)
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
