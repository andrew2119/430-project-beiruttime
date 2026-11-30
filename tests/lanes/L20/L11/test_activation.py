"""Dealer import is part of Catalog."""
from pathlib import Path

from bt_runtime.modules import discover

ROOT = Path(__file__).resolve().parents[4]


def test_catalog_serves_dealer_import_after_listings():
    modules = [module.id for module in discover(ROOT / 'services/catalog/modules')]
    assert modules.index('L03.listings') < modules.index('L20.dealer-import')

