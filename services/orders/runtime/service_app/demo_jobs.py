"""Two sample business jobs for the demonstration site, made through Orders' own steps.

Run by hand on the demonstration Orders service, once its payment recovery operator is set:

    BT_DEMO_SEED=sample-accounts-only BT_DEMO_JOBS_STAFF_ID=<id> python -m service_app.demo_jobs

BT_DEMO_JOBS_STAFF_ID is the one sample staff account that acts for the business. It has no default.

One job is left waiting for the watch. The other has the watch received and a simulated payment held, so
the business can record its work. Run it again after a minute if the payment notice is still on its way,
and as often as wanted: it adds nothing twice. An unpaid job is released 48 hours after its notice, so
`--round 2` makes a fresh pair.

`--brand` makes one job instead, at the demonstration's one made-up brand: a customer's own personalisation
order with the watch received and a simulated payment held, so the brand's staff can record its work.
BT_DEMO_JOBS_STAFF_ID is then the brand's sample staff account.
"""
import argparse
import asyncio
import json
import os
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from uuid import UUID

from . import bootstrap  # noqa: F401
from bt_contracts.orders.allocation.guarded_v3 import CurrentJobDecision, JobBinding
from bt_contracts.orders.journal.v2 import AcceptedMoney
from bt_contracts.orders.payments import PaymentCallback
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import discover
from .orders_kernel import audit, lock_order
from .payment_clock import deadline_for, initiated_until
from .payment_notices import payments_operator

BUSINESS = demo_seed.seed_id('DEMO-SEED-DEMO-BUSINESS-MAISONCADRANS')
STAFF_SETTING = 'BT_DEMO_JOBS_STAFF_ID'
REQUEST_ID = 'demo-jobs-v1'
WAIT_SECONDS = 90


@dataclass(frozen=True)
class Job:
    name: str
    order_kind: str
    price_minor: int
    paid: bool
    brand: bool = False


JOBS = (
    Job('requested', 'customization_job', 9500, False),
    Job('in-progress', 'service_job', 18000, True),
)
BRAND_JOBS = (Job('personal', 'customization_job', 24000, True, brand=True),)


def business_of(job: Job) -> UUID:
    return demo_seed.customization_brand().id if job.brand else BUSINESS


def seller_type_of(job: Job) -> str:
    return 'brand' if job.brand else 'dealer'


class Refused(Exception):
    pass


def sample_id(job: Job, round_number: int, item: str) -> UUID:
    return demo_seed.seed_id(demo_seed.demo_key('demo', 'job', f'{job.name}-{round_number}-{item}'))


def binding(job: Job, round_number: int, staff: UUID) -> JobBinding:
    def own(item):
        return sample_id(job, round_number, item)

    return JobBinding(
        operation_key=f'demo-job.{job.name}.{round_number}', actor_id=staff, organization_id=business_of(job),
        order_id=own('order'), watch_id=own('watch'), expected_revision=1, source_id=own('source'),
        source_revision=1, quote_id=own('quote'), quote_revision=1, policy_revision=1,
        order_kind=job.order_kind, buyer_id=demo_seed.account('demo', 'buyer').id, request_id=own('request'),
        request_revision=1, assessment_id=own('assessment'), assessment_revision=1, consent_revision=1,
        grant_id=own('grant'), grant_revision=1, accepted_terms_revision=1,
        accepted_line_ids=[own('line')], total_minor=job.price_minor,
    )


def staff_account() -> UUID:
    try:
        return UUID(os.environ.get(STAFF_SETTING, ''))
    except ValueError:
        raise Refused(f'Set {STAFF_SETTING} to the id of the sample staff account that acts for the business.') from None


class AcceptedSample:
    """The accepted price of one sample job, with the sample staff member acting for the business."""

    def __init__(self, job: Job):
        self.seller_type = seller_type_of(job)
        fee = job.price_minor * 5 // 100
        self.money = AcceptedMoney(
            order_kind=job.order_kind, currency='USD', price_minor=job.price_minor, buyer_fee_minor=0,
            seller_commission_minor=fee, seller_net_minor=job.price_minor - fee, shipping_minor=0,
            tax_minor=0, payable_minor=job.price_minor, refundable_max_minor=job.price_minor,
        )

    async def decision(self, tx, binding, recovery=False):
        return CurrentJobDecision(
            binding=binding, state='authorized', seller_id=binding.actor_id, seller_type=self.seller_type,
            money=self.money, next_actor=binding.actor_id,
            next_review_at=datetime.now(timezone.utc) + timedelta(hours=12),
        )


async def allocate(pool, allocate_job, wanted: JobBinding, job: Job, round_number: int) -> None:
    prior = await pool.fetchrow('SELECT organization_id,seller_id FROM l08_orders WHERE id=$1', wanted.order_id)
    if prior:
        if (prior['organization_id'], prior['seller_id']) != (wanted.organization_id, wanted.actor_id):
            raise Refused(f'The {job.name} job already belongs to another staff member. Use a new --round.')
        return
    # The customer's own watch, held by the business for the job. It is never listed for sale.
    await pool.execute(
        """INSERT INTO l08_watches(id,listing_id,seller_id,organization_id,listing_revision,sale_mode,seller_type,
        auction_committed,is_demo) VALUES($1,$2,$3,$4,1,'fixed',$5,false,true) ON CONFLICT(id) DO NOTHING""",
        wanted.watch_id, sample_id(job, round_number, 'listing'), wanted.actor_id, wanted.organization_id,
        seller_type_of(job),
    )
    outcome = await allocate_job(pool, wanted, request_id=REQUEST_ID, authority=AcceptedSample(job))
    if outcome['status'] != 'succeeded':
        raise Refused(f"The {job.name} job was refused: {outcome.get('code')}")


async def receive_and_pay(pool, intake_event, process_receipt, wanted: JobBinding, job: Job, round_number: int) -> str:
    """Record the watch as received and hold the simulated payment, both or neither. Returns the order state."""
    async with db.unit_of_work(pool) as tx:
        order = await lock_order(tx, wanted.order_id)
        if order['state'] != 'awaiting_payment':
            return order['state']
        staff, buyer = wanted.actor_id, order['buyer_id']
        now = await tx.fetchval('SELECT clock_timestamp()')
        extension = initiated_until(order, 'card', now)
        if extension is None:
            return 'payment_window_closed'
        received = order['revision'] + 1
        await tx.execute(
            """INSERT INTO l08_intake(id,order_id,actor_id,actual_watch,accessories,location,condition,occurred_at,
            revision) VALUES($1,$2,$3,'Customer wristwatch','[]'::jsonb,'Service counter',
            'Received for the agreed work',$4,$5)""",
            sample_id(job, round_number, 'intake'), order['id'], staff, now, received,
        )
        await tx.execute('UPDATE l08_orders SET revision=$2 WHERE id=$1', order['id'], received)
        await audit(tx, order['id'], 'user:' + str(staff), 'pre-release-intake', 'Watch received for the job',
                    received)
        request = SimpleNamespace(state=SimpleNamespace(request_id=REQUEST_ID))
        await intake_event(tx, request, 'intake-recorded', order['id'], received)
        attempt = sample_id(job, round_number, 'payment')
        reference = 'SIM-' + str(attempt)
        await tx.execute(
            """INSERT INTO l13_payment_attempts(id,order_id,buyer_id,quote_id,quote_revision,currency,total_minor,
            route,reference) VALUES($1,$2,$3,$4,$5,'USD',$6,'card',$7)""",
            attempt, order['id'], buyer, wanted.quote_id, wanted.quote_revision, wanted.total_minor, reference,
        )
        await tx.execute(
            """UPDATE l08_orders SET state='payment_unknown',revision=revision+1,payment_method='card',
            initiation_extended_until=$2,deadline=$3 WHERE id=$1""",
            order['id'], extension, deadline_for(order['notified_at'], 'card', extension),
        )
        await audit(tx, order['id'], 'user:' + str(buyer), 'payment-attempt', 'Simulated card attempt retained',
                    received + 1)
        result = await process_receipt(tx, PaymentCallback(
            event_id=sample_id(job, round_number, 'receipt'), attempt_id=attempt, order_id=order['id'],
            buyer_id=buyer, quote_id=wanted.quote_id, quote_revision=wanted.quote_revision, reference=reference,
            route='card', currency='USD', total_minor=wanted.total_minor, outcome='confirmed', sequence=1,
        ), REQUEST_ID)
        if not result.get('paid'):
            raise Refused(f'The simulated payment of the {job.name} job was not held.')
        return 'paid_held'


async def run(pool, modules_path, *, staff: UUID, round_number: int = 1, wait_seconds: float = 0,
              jobs: tuple[Job, ...] = JOBS) -> dict:
    """Make the jobs and answer each one's order state."""
    if payments_operator() is None:
        raise Refused('Set BT_PAYMENT_RECOVERY_OPERATOR_ID on this service first.')
    modules = {module.id: module for module in discover(modules_path)}
    allocate_job = modules['L08.allocation'].load('commitment/jobs.py:allocate_job')
    intake_event = modules['L08.allocation'].load('repository.py:event')
    process_receipt = modules['L13.payments'].load('processor.py:process_receipt')
    states = {}
    for job in jobs:
        await allocate(pool, allocate_job, binding(job, round_number, staff), job, round_number)
    for job in jobs:
        wanted = binding(job, round_number, staff)
        until = time.monotonic() + wait_seconds
        while True:
            state = await pool.fetchval('SELECT state FROM l08_orders WHERE id=$1', wanted.order_id)
            if state != 'awaiting_notification' or time.monotonic() >= until:
                break
            await asyncio.sleep(2)
        if job.paid and state == 'awaiting_payment':
            state = await receive_and_pay(pool, intake_event, process_receipt, wanted, job, round_number)
        states[job.name] = {'order_id': str(wanted.order_id), 'state': state}
    return states


async def main(arguments) -> int:
    if not demo_seed.enabled():
        print(f'Sample jobs are only for the demonstration: set {demo_seed.SWITCH}={demo_seed.SWITCH_VALUE}.',
              file=sys.stderr)
        return 2
    jobs = BRAND_JOBS if getattr(arguments, 'brand', False) else JOBS
    try:
        staff = staff_account()
        settings = Settings()
        pool = await db.create_pool(settings.database_url)
        try:
            states = await run(pool, settings.modules_path, staff=staff, round_number=arguments.round,
                               wait_seconds=WAIT_SECONDS, jobs=jobs)
        finally:
            await pool.close()
    except Refused as refusal:
        print(str(refusal), file=sys.stderr)
        return 2
    print(json.dumps(states, indent=2))
    ready = all(states[job.name]['state'] == ('paid_held' if job.paid else 'awaiting_payment') for job in jobs)
    if not ready:
        print('Not ready yet. If a job is awaiting_notification, run this again in a minute.', file=sys.stderr)
    return 0 if ready else 3


if __name__ == '__main__':
    parser = argparse.ArgumentParser(prog='python -m service_app.demo_jobs')
    parser.add_argument('--round', type=int, default=1, choices=range(1, 100), metavar='N')
    parser.add_argument('--brand', action='store_true', help='one job at the made-up brand instead')
    sys.exit(asyncio.run(main(parser.parse_args())))
