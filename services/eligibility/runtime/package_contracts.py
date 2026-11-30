"""Package service contracts through the published registration discovery."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


def package(repository, output):
    repository = Path(repository).resolve()
    with TemporaryDirectory(prefix='eligibility-contracts-') as temporary:
        staging = Path(temporary)
        registrations = staging / 'contracts' / 'registrations'
        registrations.mkdir(parents=True)
        for source in (repository / 'contracts' / 'registrations').glob('*.json'):
            shutil.copyfile(source, registrations / source.name)
        path = registrations / 'L19.json'
        registration = json.loads(path.read_text())
        declaration = {'namespace': 'eligibility.decisions.v1',
                       'path': 'packages/contracts-eligibility/decisions'}
        contracts = registration.setdefault('contracts', [])
        if declaration not in contracts:
            contracts.append(declaration)
        path.write_text(json.dumps(registration))
        for source in registrations.glob('*.json'):
            for contract in json.loads(source.read_text()).get('contracts', []):
                relative = Path(contract['path'])
                target = staging / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                if (repository / relative).is_dir():
                    shutil.copytree(repository / relative, target, dirs_exist_ok=True,
                                    ignore=shutil.ignore_patterns('node_modules', '__pycache__'))
                else:
                    shutil.copyfile(repository / relative, target)
                for fixture in contract.get('fixtures', []):
                    target = staging / fixture
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(repository / fixture, target)
        foundation = staging / 'infra' / 'foundation'
        foundation.mkdir(parents=True)
        for name in ('discover-contracts.py', 'package-contracts.py'):
            shutil.copyfile(repository / 'infra' / 'foundation' / name, foundation / name)
        subprocess.run([sys.executable, str(foundation / 'package-contracts.py'),
                        str(Path(output).resolve())], check=True)


if __name__ == '__main__':
    package(*sys.argv[1:])
