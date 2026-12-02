"""One fresh unsent request draft for the demonstration's buyer, so each Lab walk sends its own (step 27).

Run by hand on the demonstration Catalog service before each walk, once the buyer has a saved design:

    BT_DEMO_SEED=sample-accounts-only python -m service_app.demo_request_draft

The draft belongs to the demonstration set's buyer. It is bound to his newest saved design at the demonstration
brand, at that design's current revision, and is written exactly as the page's own save writes a draft, so
consent, review and send read it like any other. It is labelled "Sample watch for the Lab walk".

Every other unsent draft of the buyer is retired: it leaves his draft list but is never changed or removed and
still opens by its own link. Sent drafts stay listed; they are his submitted requests.

The same core serves a Lab story run's own buyer (`run(pool, 'run-0a1b2c3d')`), through Catalog's demo-only
`POST /v1/demo-runs/{run}/request-draft`: the draft id and the lock follow the set, so two sets never share one.

Run it as often as wanted: a second run finds the same fresh draft and nothing left to retire, so it writes
nothing. Once a walk sends the draft, the next run makes a new one.
"""
import argparse
import asyncio
import json
import sys
from uuid import UUID

from bt_contracts.catalog.request_drafts import DraftInput
from bt_contracts_core.errors import PublicError
from bt_runtime import demo_seed
from bt_runtime.app import db
from bt_runtime.app.settings import Settings
from bt_runtime.modules import Module

SAMPLE_SET = 'demo'
LOCK = 'demo-request-draft'
LABEL = 'Sample watch for the Lab walk'
REASON = 'Left by an earlier Lab walk; the demo setup gave the buyer one fresh draft.'


def module(identifier: str, *path: str) -> Module:
    return Module(
        id=identifier, root=Settings().modules_path.joinpath(*path),
        routes=(), migrations=(), authorization=None, fixtures={}, hooks={}, workers=(),
    )


class Refused(Exception):
    pass


class NoDesign(Refused):
    """The buyer has no saved design a draft can bind yet."""


def buyer_of(sample_set: str):
    """The set's buyer: a fixed set's own, or a story run's, which is derived from its name alone."""
    if sample_set == SAMPLE_SET:
        return demo_seed.account(sample_set, 'buyer')
    return next(item for item in demo_seed.run_accounts(sample_set) if item.role == 'buyer')


def draft_id(configuration_id: UUID, revision: int, attempt: int, sample_set: str = SAMPLE_SET) -> UUID:
    """Pinned per set, design, revision and attempt; a sent or retired draft moves the next run to the next attempt."""
    item = f'{configuration_id}:{revision}:{attempt}'
    return demo_seed.seed_id(demo_seed.demo_key(sample_set, 'request-draft', item))


async def current_design(tx, buyer: UUID, brand: UUID):
    """The buyer's newest saved design at the brand that a draft can bind, read as the options page answers it."""
    drafts = module('L08.request-drafts', 'request-drafts')
    confirmed = drafts.load('configurations.py:confirmed')
    snapshot = module('L10.options-color', 'options', 'color').load('routes.py:snapshot')
    designs = await tx.fetch(
        'SELECT * FROM l10_configurations WHERE owner_id=$1 AND brand_id=$2 ORDER BY updated_at DESC,id DESC',
        buyer, brand,
    )
    for row in designs:
        try:
            return confirmed(json.loads(json.dumps(await snapshot(tx, row))), row['id'], row['revision'])
        except PublicError:
            continue
    return None


def answer(value: dict, fresh: UUID, created: bool, retired: list) -> dict:
    return {
        'draft_id': str(fresh), 'path': f'/custom-requests?draft={fresh}',
        'configuration_id': value['id'], 'configuration_revision': value['revision'],
        'created': created, 'retired': [str(item) for item in retired],
    }


async def run(pool, sample_set: str = SAMPLE_SET) -> dict:
    """Leave the set's buyer exactly one fresh unsent draft on his current design, and answer it."""
    buyer, brand = buyer_of(sample_set).id, demo_seed.customization_brand().id
    bound = module('L08.request-drafts', 'request-drafts').load('configurations.py:bound')
    async with db.unit_of_work(pool) as tx:
        await tx.execute('SELECT pg_advisory_xact_lock(hashtext($1))', LOCK if sample_set == SAMPLE_SET else f'{LOCK}:{sample_set}')
        value = await current_design(tx, buyer, brand)
        if value is None:
            raise NoDesign('Save a design as Karim at the demo brand first (Personalize). Nothing was changed.')
        configuration_id, revision = UUID(value['id']), value['revision']
        attempt, created = 1, False
        while True:
            fresh = draft_id(configuration_id, revision, attempt, sample_set)
            row = await tx.fetchrow(
                'SELECT d.*,EXISTS(SELECT 1 FROM l08_retired_drafts r WHERE r.draft_id=d.id) AS retired'
                ' FROM l08_request_drafts d WHERE d.id=$1', fresh,
            )
            if row is None:
                content = DraftInput(
                    kind='customization', watch_context='owned_watch', watch_reference=LABEL,
                    configuration_id=configuration_id, configuration_revision=revision,
                ).model_dump(mode='json')
                content = bound(content, value)
                await tx.execute(
                    'INSERT INTO l08_request_drafts(id,owner_id,content) VALUES($1,$2,$3::jsonb)',
                    fresh, buyer, json.dumps(content),
                )
                await tx.execute(
                    "INSERT INTO l08_draft_audit(draft_id,actor_id,action,revision) VALUES($1,$2,'created',1)",
                    fresh, demo_seed.ACTOR,
                )
                created = True
                break
            if row['owner_id'] != buyer:
                raise Refused('The sample draft id is held by another account. Nothing was changed.')
            # Sent, retired or edited since: no longer fresh, so the next attempt is.
            if row['submitted_request_id'] is None and not row['retired'] and row['revision'] == 1:
                break
            attempt += 1
        leftovers = await tx.fetch(
            'SELECT id,revision FROM l08_request_drafts d WHERE owner_id=$1 AND submitted_request_id IS NULL AND id<>$2'
            ' AND NOT EXISTS (SELECT 1 FROM l08_retired_drafts r WHERE r.draft_id=d.id) ORDER BY created_at,id',
            buyer, fresh,
        )
        for leftover in leftovers:
            await tx.execute('INSERT INTO l08_retired_drafts(draft_id,reason) VALUES($1,$2)', leftover['id'], REASON)
            await tx.execute(
                "INSERT INTO l08_draft_audit(draft_id,actor_id,action,revision) VALUES($1,$2,'retired',$3)",
                leftover['id'], demo_seed.ACTOR, leftover['revision'],
            )
    return answer(value, fresh, created, [leftover['id'] for leftover in leftovers])


async def main(arguments) -> int:
    if not demo_seed.enabled():
        print(f'The sample draft is only for the demonstration: set {demo_seed.SWITCH}={demo_seed.SWITCH_VALUE}.',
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
    argparse.ArgumentParser(prog='python -m service_app.demo_request_draft').parse_args()
    sys.exit(asyncio.run(main(argparse.Namespace())))
