"""The agreed price of each sample business job of the demonstration, kept where its buyer reads it.

Orders makes the sample jobs (services/orders/runtime/service_app/demo_jobs.py), each bound to a quote id
of its own. The buyer's care history asks Pricing for that quote to show the work agreed and its warranty,
so Pricing must hold it: issued to the sample buyer and accepted on the very line and total Orders holds.

Run by hand on the demonstration Pricing service, with the round and staff account the jobs were made with:

    BT_DEMO_SEED=sample-accounts-only BT_DEMO_JOBS_STAFF_ID=<id> python -m service_app.demo_quotes --round N

It adds nothing twice. Nothing is announced: the jobs already exist in Orders, and an announced acceptance
would ask Orders to open another one.

`--brand` holds the quote of the made-up brand's job instead (Orders' `demo_jobs --brand`), with
BT_DEMO_JOBS_STAFF_ID the brand's sample staff account that job was made with. Its quote is kept as the
business's sample personal job's is, at the repair desk: a quote at the brand desk is read back only against
the brand's current customization request and assessment, which the sample job does not have.
"""
import argparse
import asyncio
import json
import os
import sys
from datetime import timedelta
from uuid import UUID

from bt_contracts.pricing.quotes.assessed import IssueQuote
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from .current import JOB_POLICY, amounts, digest

STAFF_SETTING = 'BT_DEMO_JOBS_STAFF_ID'
KIND = 'repair'


class Refused(Exception):
    pass


def staff_account() -> UUID:
    try:
        return UUID(os.environ.get(STAFF_SETTING, ''))
    except ValueError:
        raise Refused(f'Set {STAFF_SETTING} to the id of the sample staff account that acts for the business.') from None


def quote_id(job: demo_seed.SampleJob, round_number: int) -> UUID:
    return demo_seed.sample_job_id(job, round_number, 'quote')


def issued(job: demo_seed.SampleJob, round_number: int, staff: UUID, now) -> dict:
    """The quote as Pricing issues one: the job's one line, its warranty and terms, with their digest."""
    def own(item):
        return str(demo_seed.sample_job_id(job, round_number, item))

    body = IssueQuote(
        source_id=own('source'), source_revision=1, assessment_id=own('assessment'), assessment_revision=1,
        currency='USD', lines=[{'id': own('line'), 'label': job.work, 'kind': 'labor', 'mandatory': True,
                                'amount_minor': job.price_minor, 'part_reference': None}],
        assessment_fee_minor=0, return_fee_minor=0, warranty_terms=job.warranty,
        modification_terms='Only the agreed work, nothing else changed on the watch',
        indicative_min_minor=job.price_minor, indicative_max_minor=job.price_minor,
        indicative_basis='The agreed sample work', lead_time_days=7, schedule_id='usd-job-v2',
    )
    snapshot = body.model_dump(mode='json')
    snapshot['expires_at'] = (now + timedelta(minutes=15)).isoformat()
    snapshot.update(id=str(quote_id(job, round_number)), revision=1, kind=KIND,
                    buyer_id=str(demo_seed.account('demo', 'buyer').id),
                    organization_id=str(demo_seed.sample_job_business(job)), author_id=str(staff),
                    diagnosis=job.work, policy=JOB_POLICY, created_at=now.isoformat())
    snapshot['terms_digest'] = digest(snapshot)
    snapshot['full_total'] = amounts(snapshot['lines'], [own('line')], 0)
    return snapshot


async def keep(pool, job: demo_seed.SampleJob, round_number: int, staff: UUID) -> str:
    """Hold one job's quote, accepted by its buyer. Answers 'made' or 'kept'."""
    wanted = quote_id(job, round_number)
    async with db.unit_of_work(pool) as tx:
        await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', f'demo-quote:{wanted}')
        prior = await tx.fetchrow('SELECT buyer_id,organization_id,state FROM l14_assessed_quotes WHERE id=$1', wanted)
        if prior:
            if prior['state'] != 'accepted':
                raise Refused(f'The {job.name} quote is {prior["state"]}, not accepted. Use a new --round.')
            return 'kept'
        now = await tx.fetchval('SELECT clock_timestamp()')
        snapshot = issued(job, round_number, staff, now)
        line = snapshot['lines'][0]['id']
        await tx.execute(
            """INSERT INTO l14_assessed_quotes(id,kind,source_id,source_revision,buyer_id,organization_id,author_id,
            revision,snapshot,expires_at,state) VALUES($1,$2,$3,1,$4,$5,$6,1,$7::jsonb,$8,'accepted')""",
            wanted, KIND, UUID(snapshot['source_id']), UUID(snapshot['buyer_id']),
            UUID(snapshot['organization_id']), staff, json.dumps(snapshot), now + timedelta(minutes=15))
        await tx.execute(
            """INSERT INTO l14_quote_decisions(quote_id,actor_id,decision,selected_line_ids,amounts,terms_digest,
            decided_at,accepted_fee_lines) VALUES($1,$2,'accepted',$3::jsonb,$4::jsonb,$5,$6,$7::jsonb)""",
            wanted, UUID(snapshot['buyer_id']), json.dumps([line]), json.dumps(snapshot['full_total']),
            snapshot['terms_digest'], now, json.dumps({'assessment': False, 'return_transport': False}))
        return 'made'


async def run(pool, *, staff: UUID, round_number: int = 1, brand: bool = False) -> dict:
    """Hold the quote of each sample job, the business's pair or the made-up brand's job, and answer, per job,
    its id and whether it was made."""
    jobs = demo_seed.SAMPLE_BRAND_JOBS if brand else demo_seed.SAMPLE_JOBS
    return {job.name: {'quote_id': str(quote_id(job, round_number)),
                       'state': await keep(pool, job, round_number, staff)}
            for job in jobs}


async def main(arguments) -> int:
    if not demo_seed.enabled():
        print(f'Sample quotes are only for the demonstration: set {demo_seed.SWITCH}={demo_seed.SWITCH_VALUE}.',
              file=sys.stderr)
        return 2
    try:
        staff = staff_account()
        settings = Settings()
        pool = await db.create_pool(settings.database_url)
        try:
            quotes = await run(pool, staff=staff, round_number=arguments.round,
                               brand=getattr(arguments, 'brand', False))
        finally:
            await pool.close()
    except Refused as refusal:
        print(str(refusal), file=sys.stderr)
        return 2
    print(json.dumps(quotes, indent=2))
    return 0


if __name__ == '__main__':
    parser = argparse.ArgumentParser(prog='python -m service_app.demo_quotes')
    parser.add_argument('--round', type=int, default=1, choices=range(1, 100), metavar='N')
    parser.add_argument('--brand', action='store_true', help="the made-up brand's job instead")
    sys.exit(asyncio.run(main(parser.parse_args())))
