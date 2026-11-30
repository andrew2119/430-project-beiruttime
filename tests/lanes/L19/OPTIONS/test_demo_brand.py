"""The demonstration customization brand: valid offerings for every part, clean wording, demo only."""

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
spec = importlib.util.spec_from_file_location('demo_seed_customization', ROOT / 'demo/seed_customization.py')
seed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seed)
DATA = json.loads(seed.DATA.read_text(encoding='utf-8'))
PARTS = ('case', 'bezel', 'crystal', 'dial', 'markers', 'hands', 'crown', 'strap')
LOCAL = 'postgresql://owner:secret@127.0.0.1:54329/db'


def texts(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for entry in value.values():
            yield from texts(entry)
    elif isinstance(value, list):
        for entry in value:
            yield from texts(entry)


def test_every_option_passes_the_publishing_rules():
    brand, rows = seed.plan(DATA)
    assert len(rows) == len(DATA['options']) == len({option_id for _, option_id, _ in rows})
    assert brand['public_name'] == 'Atelier Arz'
    assert all(d['base_models'] == [DATA['base_model']] and d['calibers'] == [DATA['caliber']] for _, _, d in rows)


@pytest.mark.parametrize('part', PARTS)
def test_each_part_offers_materials_and_colours_with_listed_prices(part):
    _, rows = seed.plan(DATA)
    for kind in ('material', 'color'):
        offered = [d for k, _, d in rows if k == kind and d['component'] == part]
        assert len(offered) >= 2
        assert all(isinstance(d['details']['price_change_usd_minor'], int) for d in offered)


def test_the_dial_tab_offers_dial_designs_that_each_change_the_dial_face():
    _, rows = seed.plan(DATA)
    designs = [d for k, _, d in rows if k == 'dial']
    assert len(designs) >= 3 and all(d['component'] == 'dial' for d in designs)
    swatches = [d['details']['swatch'].lower() for d in designs]
    assert len(set(swatches)) == len(swatches)


def test_a_dial_design_without_a_swatch_keeps_its_stored_shape():
    details = {'dial': {'en': 'Sector', 'ar': 'قطاعي'}, 'hands': {'en': 'Leaf', 'ar': 'ورقية'},
               'markers': {'en': 'Baton', 'ar': 'خطية'}, 'provenance': 'original', 'source_reference': 'arz-dial-sector'}
    assert seed.validator('dial')(details, 'dial') == details
    assert seed.validator('dial')({**details, 'swatch': '#c4c7cc'}, 'dial')['swatch'] == '#c4c7cc'


def test_each_dial_design_lists_its_own_price():
    _, rows = seed.plan(DATA)
    prices = [d['details']['price_change_usd_minor'] for k, _, d in rows if k == 'dial']
    assert all(isinstance(price, int) and price > 0 for price in prices)
    assert len(set(prices)) == len(prices)


def test_each_finishing_package_names_a_different_case_finish():
    _, rows = seed.plan(DATA)
    finishes = [d['details'].get('case_finish') for k, _, d in rows if k == 'sophistication']
    assert len(finishes) >= 2 and len(set(finishes)) == len(finishes)
    assert all(finish in ('polished', 'brushed', 'black') for finish in finishes)


def test_a_finishing_package_without_a_case_finish_keeps_its_stored_shape():
    finishing = next(d for k, _, d in seed.plan(DATA)[1] if k == 'sophistication')['details']
    older = {key: value for key, value in finishing.items() if key != 'case_finish'}
    assert seed.validator('sophistication')(older, 'package') == older


def test_the_finishing_tab_offers_a_priced_case_back_engraving():
    _, rows = seed.plan(DATA)
    engravings = [d for k, _, d in rows if k == 'engraving']
    assert len(engravings) == 1 and engravings[0]['component'] == 'case'
    details = engravings[0]['details']
    assert details['position'] == 'case_back' and details['max_lines'] == 3 and details['max_line_length'] == 24
    assert isinstance(details['price_change_usd_minor'], int) and details['price_change_usd_minor'] > 0


def test_an_engraving_without_a_price_keeps_its_stored_shape():
    details = {'position': 'case_back', 'max_lines': 3, 'max_line_length': 24}
    assert seed.validator('engraving')(details, 'case') == details


def test_no_visible_wording_reads_as_test_data():
    visible = ' '.join(texts(DATA)).lower()
    assert 'sample' not in visible and 'synthetic' not in visible and 'fixture' not in visible


@pytest.mark.parametrize('environ', [{}, {'BT_ENVIRONMENT': 'demo'},
                                     {'BT_ENVIRONMENT': 'production', 'BT_DEMO_SEED': 'sample-accounts-only'}])
def test_refuses_outside_a_demo_that_asked_for_seeding(environ):
    with pytest.raises(SystemExit):
        seed.require_demo(environ)


def test_refuses_a_database_that_is_not_local():
    manifest = {'services': {name: {'env': {'BT_DATABASE_OWNER_URL': LOCAL}} for name in seed.SERVICES}}
    assert seed.owner_urls(manifest) == {name: LOCAL for name in seed.SERVICES}
    manifest['services']['catalog']['env']['BT_DATABASE_OWNER_URL'] = 'postgresql://owner:secret@db.internal:5432/db'
    with pytest.raises(SystemExit):
        seed.owner_urls(manifest)


class Untouched:
    """Stands in for the identity and directory databases, so only the catalog writes are checked."""

    def transaction(self):
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def execute(self, *args):
        return 'OK'

    async def close(self):
        pass


@pytest.mark.asyncio
async def test_seeding_again_republishes_only_the_options_that_changed(database_owner_url):
    import asyncpg
    from bt_runtime.app import db

    await db.migrate(database_owner_url, ROOT / 'services/catalog/modules')
    urls = {'identity': 'identity', 'catalog': database_owner_url, 'service-operations': 'directory'}

    async def connect(url):
        return await asyncpg.connect(url) if url == database_owner_url else Untouched()

    async def revisions(conn, brand_id):
        rows = await conn.fetch('SELECT option_id,max(revision) AS latest FROM l10_options WHERE brand_id=$1 GROUP BY option_id',
                                brand_id)
        return {row['option_id']: row['latest'] for row in rows}

    brand, rows = seed.plan(DATA)
    older = [(kind, option_id, {**definition, 'details': {key: value for key, value in definition['details'].items()
                                                         if key != 'case_finish'}}) for kind, option_id, definition in rows]
    await seed.apply(brand, older, urls, connect)
    await seed.apply(brand, older, urls, connect)
    await seed.apply(brand, rows, urls, connect)
    await seed.apply(brand, rows, urls, connect)
    conn = await asyncpg.connect(database_owner_url)
    try:
        latest = await revisions(conn, brand['id'])
        finished = {option_id for kind, option_id, d in rows if 'case_finish' in d['details']}
        assert finished and latest == {option_id: 2 if option_id in finished else 1 for _, option_id, _ in rows}
        for kind, option_id, definition in rows:
            stored = await conn.fetchval('SELECT definition FROM l10_options WHERE brand_id=$1 AND kind=$2 AND option_id=$3 '
                                         'ORDER BY revision DESC LIMIT 1', brand['id'], kind, option_id)
            assert json.loads(stored) == definition
    finally:
        await conn.close()
