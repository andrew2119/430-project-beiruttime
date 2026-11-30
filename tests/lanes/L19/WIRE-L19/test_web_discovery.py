import json
from pathlib import Path
import shutil
import subprocess

import pytest

ROOT = Path(__file__).resolve().parents[4]


def run_discovery(root, lanes, *, actual_fragment=False):
    scripts = root / 'web' / 'scripts'
    scripts.mkdir(parents=True)
    (root / 'web' / 'registrations').mkdir()
    contracts = root / 'contracts' / 'registrations'
    contracts.mkdir(parents=True)
    shutil.copyfile(ROOT / 'web/scripts/generate-nav.mjs', scripts / 'generate-nav.mjs')
    for lane in lanes:
        if actual_fragment:
            shutil.copyfile(ROOT / 'contracts/registrations' / (lane + '.json'),
                            contracts / (lane + '.json'))
            shutil.copyfile(ROOT / 'web/registrations' / (lane + '.ts'),
                            root / 'web/registrations' / (lane + '.ts'))
        else:
            (contracts / (lane + '.json')).write_text(json.dumps({
                'version': 1, 'lane': lane, 'contracts': [],
            }))
            (root / 'web' / 'registrations' / (lane + '.ts')).write_text(
                'export default {};\n')
    return subprocess.run(
        ['node', str(scripts / 'generate-nav.mjs')],
        cwd=root, capture_output=True, text=True, timeout=10,
    )


def test_actual_discovery_admits_all_published_lanes(tmp_path):
    lanes = [f'L{number:02}' for number in range(26)]
    result = run_discovery(tmp_path, lanes)
    assert result.returncode == 0, result.stderr
    generated = (tmp_path / 'web' / 'registry.generated.ts').read_text()
    for lane in lanes:
        assert generated.count("from './registrations/" + lane + "'") == 1
    assert json.loads((tmp_path / 'web' / 'contracts.generated.json').read_text()) == []


def test_actual_lane_fragment_is_discoverable(tmp_path):
    result = run_discovery(tmp_path, ['L19'], actual_fragment=True)
    assert result.returncode == 0, result.stderr
    generated = (tmp_path / 'web' / 'registry.generated.ts').read_text()
    assert generated.count("from './registrations/L19'") == 1
    assert json.loads((tmp_path / 'web' / 'contracts.generated.json').read_text()) == []


def test_absent_optional_fragments_leave_an_empty_index(tmp_path):
    result = run_discovery(tmp_path, [])
    assert result.returncode == 0, result.stderr
    generated = (tmp_path / 'web' / 'registry.generated.ts').read_text()
    assert 'export const registrations: Registration[] = [];' in generated
    assert "from './registrations/" not in generated
    assert json.loads((tmp_path / 'web' / 'contracts.generated.json').read_text()) == []


@pytest.mark.parametrize('lane', ['L26', 'L99'])
def test_actual_discovery_rejects_unpublished_lanes(tmp_path, lane):
    result = run_discovery(tmp_path, [lane])
    assert result.returncode != 0
    assert 'Invalid contract registration' in result.stderr
    assert not (tmp_path / 'web' / 'registry.generated.ts').exists()
