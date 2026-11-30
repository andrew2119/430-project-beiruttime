"""Exercise the image's packaging entrypoint with a fresh output directory."""
import os
from pathlib import Path
import subprocess
import sys

import pytest


def test_decisions_contract_is_packaged_before_service_import(tmp_path):
    repository = Path(__file__).resolve().parents[4]
    entrypoint = repository / 'services/eligibility/runtime/package_contracts.py'
    if not entrypoint.is_file():
        pytest.skip('Source packaging is checked from the repository')
    output = tmp_path / 'contracts'
    subprocess.run([sys.executable, str(entrypoint), str(repository), str(output)], check=True)
    environment = dict(os.environ, PYTHONPATH=os.pathsep.join(map(str, (
        output, repository / 'services/eligibility/runtime', repository / 'services/eligibility/modules'))))
    subprocess.run([sys.executable, '-c',
        'from bt_contracts.eligibility.decisions.v1 import Current, RequestFacts; '
        'from service_app.main import create_app; '
        'from decisions.routes import router; '
        'assert router.prefix == "/v1/eligibility-decisions"; assert callable(create_app)'],
        env=environment, cwd=tmp_path, check=True)
