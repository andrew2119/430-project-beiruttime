import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGER = ROOT / 'infra/foundation/package-contracts.py'


def run_packager(cwd, *args):
    return subprocess.run(
        [sys.executable, '-B', str(PACKAGER), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
    )


@pytest.mark.parametrize('flag', ['--help', '-h'])
def test_help_writes_nothing(tmp_path, flag):
    result = run_packager(tmp_path, flag)
    assert result.returncode == 0, result.stderr
    assert 'usage:' in result.stdout
    assert 'output_folder' in result.stdout
    assert 'Package registered Python contract source' in result.stdout
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize(('args', 'error'), [
    ((), 'the following arguments are required: output_folder'),
    (('first', 'second'), 'unrecognized arguments: second'),
    (('-x',), "output_folder must not start with '-'"),
    (('--he',), "output_folder must not start with '-'"),
    (('--hel',), "output_folder must not start with '-'"),
    (('--',), 'the following arguments are required: output_folder'),
    (('--', '-x'), "output_folder must not start with '-'"),
    (('-',), "output_folder must not start with '-'"),
    (('-1',), "output_folder must not start with '-'"),
])
def test_invalid_arguments_write_nothing(tmp_path, args, error):
    result = run_packager(tmp_path, *args)
    assert result.returncode != 0
    assert 'usage:' in result.stderr
    assert error in result.stderr
    assert list(tmp_path.iterdir()) == []


def test_packages_registered_layout(tmp_path):
    result = run_packager(tmp_path, 'output')
    assert result.returncode == 0, result.stderr

    source = ROOT / 'packages/contracts-orders/brand-jobs'
    packaged = tmp_path / 'output/bt_contracts/orders/brand_jobs'
    expected = {
        path.relative_to(source): path.read_bytes()
        for path in source.rglob('*')
        if path.is_file() and not {'__pycache__', 'node_modules'}.intersection(path.parts)
    }
    assert Path('contract.py') in expected
    assert {
        path.relative_to(packaged): path.read_bytes()
        for path in packaged.rglob('*')
        if path.is_file()
    } == expected
