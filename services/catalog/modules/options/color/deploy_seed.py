"""Deploy-applied options of the made-up customization brand: the demo data file's parts and demo prices.

Each option passes the same contract and the same option-kind rules a brand's own publish passes, and is stored
as that publish stores it (revision 1, the brand's catalog lock held), with the deploy seed as the recorded
author, and every row is entered in the seed's ownership record. An option id the seed did not insert is logged
and never touched; a later revision the brand publishes itself is left as it is. The data file is read in a
worker thread outside any transaction, within the seed's time budget.
"""
import asyncio
import json
from uuid import UUID
from bt_contracts.catalog.options import OptionWrite
from bt_runtime import demo_seed
from bt_runtime.modules import discover

HOOK = 'catalog.options-{}.v1'


def validators(modules_path) -> dict:
    """Each option kind's rules, by the hook its own module registers for the publish route."""
    found = {}
    for module in discover(modules_path):
        for name, reference in module.hooks.items():
            if name.startswith('catalog.options-'):
                found[name] = module.load(reference)
    return found


def plan(data: dict, rules: dict) -> list:
    """(kind, option id, definition) for each option, as the publish route would store it."""
    rows = []
    for option in data['options']:
        body = OptionWrite(expected_revision=0, component=option['component'], label=option['label'],
                           base_models=[data['base_model']], calibers=[data['caliber']], available=True,
                           details=option['details'])
        rule = rules.get(HOOK.format(option['kind']))
        if rule is None:
            raise ValueError('An option kind of the customization file has no rules here')
        definition = {**body.model_dump(mode='json', exclude={'expected_revision'}),
                      'details': rule(body.details, body.component)}
        rows.append((option['kind'], UUID(option['id']), definition))
    return rows


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    data = await asyncio.get_running_loop().run_in_executor(None, demo_seed.customization)
    rows = plan(data, validators(settings.modules_path))
    brand, key = demo_seed.customization_brand(), demo_seed.customization_key('options')
    counts = {'created': 0, 'kept': 0, 'foreign': 0}
    async with demo_seed.transaction(settings.database_url, 'catalog-options') as tx:
        # The publish route's own catalog lock, without waiting: a brand publishing now makes this step busy.
        if not await tx.fetchval('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))', f'l10-brand:{brand.id}'):
            raise demo_seed.Busy('catalog-options')
        for kind, option_id, definition in rows:
            row = {'brand_id': brand.id, 'kind': kind, 'option_id': option_id, 'revision': 1}
            if await demo_seed.owned(tx, 'l10_options', row, key):
                counts['kept'] += 1
                continue
            written = await tx.fetchval(
                '''INSERT INTO l10_options(brand_id,kind,option_id,revision,definition,created_by)
                VALUES($1,$2,$3,1,$4::jsonb,$5) ON CONFLICT DO NOTHING RETURNING option_id''',
                brand.id, kind, option_id, json.dumps(definition), demo_seed.ACTOR)
            if written is None:
                demo_seed.report('catalog-options', f'foreign {key}: a {kind} option id already in use')
                counts['foreign'] += 1
                continue
            await demo_seed.record(tx, key, 'l10_options', row)
            counts['created'] += 1
    return counts
