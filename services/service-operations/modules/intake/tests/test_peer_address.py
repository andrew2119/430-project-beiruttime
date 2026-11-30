"""Intake finds each peer by either address setting, so a live service never falls back to a local name."""
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest

spec = spec_from_file_location('intake_dependencies', Path(__file__).resolve().parents[1] / 'dependencies.py')
dependencies = module_from_spec(spec)
spec.loader.exec_module(dependencies)


@pytest.mark.parametrize('settings,expected', [
    ({'BT_SERVICE_OPERATIONS_URL': 'http://first', 'SERVICE_OPERATIONS_API_URL': 'http://second'}, 'http://first'),
    ({'SERVICE_OPERATIONS_API_URL': 'http://second'}, 'http://second'),
    ({}, 'http://service-operations:8000'),
])
def test_a_peer_address_comes_from_either_setting(monkeypatch, settings, expected):
    for name in ('BT_SERVICE_OPERATIONS_URL', 'SERVICE_OPERATIONS_API_URL'):
        monkeypatch.delenv(name, raising=False)
    for name, value in settings.items():
        monkeypatch.setenv(name, value)
    assert dependencies.address('service-operations') == expected
