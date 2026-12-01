"""Demo only: adds one onboarded brand that offers customization, so Personalize works end to end.

Run after the demo databases are migrated, with the run directory of the stack:

    BT_ENVIRONMENT=demo BT_DEMO_SEED=sample-accounts-only python demo/seed_customization.py --run <run directory>

It writes only its own brand rows (a business, its directory profile and its options), marked as a demonstration
business, and a second run changes nothing. It refuses any other environment and any database that is not local.
"""

import argparse
import asyncio
import importlib.util
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID, NAMESPACE_URL, uuid5

ROOT = Path(__file__).resolve().parents[1]
DATA = Path(__file__).with_name('customization.json')
ACTOR = uuid5(NAMESPACE_URL, 'beirut-time/demo-customization/operator')
ASSURANCE = 'DEMO-SEED-NO-ASSURANCE'
SERVICES = ('identity', 'service-operations', 'catalog')
LOCAL = {'127.0.0.1', 'localhost', '::1'}


def require_demo(environ):
    if environ.get('BT_ENVIRONMENT') != 'demo' or environ.get('BT_DEMO_SEED') != 'sample-accounts-only':
        raise SystemExit('Refused: the demonstration brand is added only to a demo environment that asked for seeding.')


def owner_urls(manifest):
    urls = {name: manifest['services'][name]['env']['BT_DATABASE_OWNER_URL'] for name in SERVICES}
    if any(urlsplit(url).hostname not in LOCAL for url in urls.values()):
        raise SystemExit('Refused: the demonstration brand is added only to local databases.')
    return urls


def validator(kind):
    path = ROOT / 'services/catalog/modules/options' / kind / 'schema.py'
    spec = importlib.util.spec_from_file_location(f'demo_option_{kind}', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.validate


def plan(data):
    """The rows to write, each option checked by the same contract and rules a brand's own publish passes."""
    from bt_contracts.catalog.options import OptionWrite

    rows = []
    for option in data['options']:
        body = OptionWrite(expected_revision=0, component=option['component'], label=option['label'],
                           base_models=[data['base_model']], calibers=[data['caliber']], available=True,
                           details=option['details'])
        details = validator(option['kind'])(body.details, body.component)
        definition = {**body.model_dump(mode='json', exclude={'expected_revision'}), 'details': details}
        rows.append((option['kind'], UUID(option['id']), definition))
    return {**data['brand'], 'id': UUID(data['brand']['id'])}, rows


async def apply(brand, rows, urls, connect):
    identity = await connect(urls['identity'])
    try:
        async with identity.transaction():
            await identity.execute(
                '''INSERT INTO l02_businesses(id,legal_name,public_name,kind,capabilities,assurance_reference,sample,created_by)
                VALUES($1,$2,$3,'brand',$4,$5,true,$6) ON CONFLICT (id) DO NOTHING''',
                brand['id'], brand['legal_name'], brand['public_name'], ['customization'], ASSURANCE, ACTOR)
            await identity.execute(
                '''INSERT INTO l02_business_history(business_id,actor_id,revision,action,reason)
                VALUES($1,$2,1,'onboarded','Demonstration brand for the demo environment')
                ON CONFLICT (business_id,revision) DO NOTHING''', brand['id'], ACTOR)
    finally:
        await identity.close()
    catalog = await connect(urls['catalog'])
    try:
        async with catalog.transaction():
            # A changed option is published as its next revision, the way a brand republishes it, so a demo
            # already seeded picks up new prices and looks; an unchanged one writes nothing.
            for kind, option_id, definition in rows:
                await catalog.execute(
                    '''INSERT INTO l10_options(brand_id,kind,option_id,revision,definition,created_by)
                    SELECT $1,$2,$3,coalesce(max(revision),0)+1,$4::jsonb,$5 FROM l10_options
                    WHERE brand_id=$1 AND kind=$2 AND option_id=$3
                    HAVING coalesce((array_agg(definition ORDER BY revision DESC))[1] <> $4::jsonb, true)
                    ON CONFLICT (brand_id,kind,option_id,revision) DO NOTHING''',
                    brand['id'], kind, option_id, json.dumps(definition), ACTOR)
    finally:
        await catalog.close()
    # The directory entry comes last: the brand is listed only once everything it offers is in place.
    directory = await connect(urls['service-operations'])
    try:
        async with directory.transaction():
            await directory.execute(
                '''INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,visit_ar,scope_en,scope_ar,published)
                VALUES($1,1,$2,$3,$4,$5,$6,$7,true) ON CONFLICT (organization_id) DO NOTHING''',
                brand['id'], ['customization'], brand['contact'], brand['visit_en'], brand['visit_ar'],
                brand['scope_en'], brand['scope_ar'])
    finally:
        await directory.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description='Add the demonstration customization brand to a demo stack.')
    parser.add_argument('--run', required=True, type=Path, help='run directory of the started stack')
    arguments = parser.parse_args(argv)
    require_demo(os.environ)
    run = arguments.run.resolve()
    urls = owner_urls(json.loads((run / 'native-v1.json').read_text(encoding='utf-8')))
    sys.path[:0] = [str(run / 'domain-contracts'),
                    *(str(ROOT / 'packages' / name / 'src') for name in ('runtime', 'contracts-core'))]
    import asyncpg

    brand, rows = plan(json.loads(DATA.read_text(encoding='utf-8')))
    asyncio.run(apply(brand, rows, urls, asyncpg.connect))
    print(f'Demonstration brand ready: {brand["public_name"]}, {len(rows)} options.')


if __name__ == '__main__':
    main()
