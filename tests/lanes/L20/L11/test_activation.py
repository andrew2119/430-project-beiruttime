"""Dealer import is part of Catalog and has a page that opens it."""
from pathlib import Path

from bt_runtime.modules import discover

ROOT = Path(__file__).resolve().parents[4]


def test_catalog_serves_dealer_import_after_listings():
    modules = [module.id for module in discover(ROOT / 'services/catalog/modules')]
    assert modules.index('L03.listings') < modules.index('L20.dealer-import')


def test_the_page_opens_the_import_screen():
    page = ROOT / 'web/app/(dealer-import)/seller/import/page.tsx'
    assert '<DealerImport/>' in page.read_text()
