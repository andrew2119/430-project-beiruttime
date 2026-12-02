"""Run every pinned test file of one batch group branch and report each pinned case.

Usage: python .github/ci/pinned.py <report.json>

pinned-tests.json belongs to one batch group branch (bt/group-batch-<n>). It names that branch,
the Pricing migration the branch must apply, its test files, the sha256 each must have and every
case each must report. The job runs only on that branch's own runs, from the tested tree, and
reads the copy of pinned-tests.json committed in the tested commit. BT_CI_BRANCH names the branch
under test; when it is not the branch the file names, no pinned proof is made and the report is red.

First the Pricing migration check, on the job's fresh Pricing database: the migration file has its
pinned sha256, no migration ledger exists yet, the Pricing migrations apply as the database owner,
and the ledger then holds the pinned checksum for that step and not the rejected one.

Then every file runs alone, in fresh processes:
  - lane: from the repository root under its service's runtime profile, as
    pytest -c services/<service>/runtime/pyproject.toml -p bt_runtime.testing <file>,
    with the file's folder first on the import path;
  - service: from the service runtime folder, under that service's own test profile;
  - unittest: unittest discovery of that one file;
  - vitest: Vitest with the named config, from the web folder.
A pytest file is collected in one session and run in another, and both sessions record every item
and every setup, call and teardown outcome, as services.py does. A Vitest file is listed and then
run. A file passes only when its sha256 matches, the collection or listing and the run name the same
cases, every record agrees with itself (exit codes, file and suite statuses, totals, failure
messages), and the cases are exactly the pinned ones, each once, each passed. Anything else, such as
an unknown outcome, a contradictory total or an unreadable record, fails the file.

A name in tests/lanes/L13/orders/test_payments.py may hold <uuid4> where the test id carries a fresh
version 4 UUID on every session; only those three cases of only that file are compared that way.
LIMIT bounds a stuck process; it is not a timing check.
"""
from collections import Counter
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import posixpath
import re
import shutil
import subprocess
import sys
import unittest
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bt_ci import NAMES, ROOT, SHARED, common_environment, database_urls, package_contracts, require, \
    strict_json, work_dir, write_report  # noqa: E402

PINNED = HERE / 'pinned-tests.json'
WEB = ROOT / 'web'
LIMIT = 900
MIGRATION_LIMIT = 90
BRANCH = re.compile(r'bt/group-batch-[A-Za-z0-9._-]+')
HEX64 = re.compile(r'[0-9a-f]{64}')
STEP = re.compile(r'[A-Za-z0-9._/-]+')
WEB_TEST = re.compile(r'.+\.(test|spec)\.[cm]?[jt]sx?')
TOP = {'schema', 'about', 'branch', 'pricing_migration', 'cases', 'files'}
MIGRATION = {'file', 'sha256', 'rejected_sha256', 'step'}
FIELDS = {
    'lane': {'file', 'kind', 'service', 'sha256', 'tests'},
    'service': {'file', 'kind', 'service', 'sha256', 'tests'},
    'unittest': {'file', 'kind', 'sha256', 'tests'},
    'vitest': {'file', 'kind', 'config', 'sha256', 'tests'},
}
RESULT = {'file', 'kind', 'service', 'config', 'sha256', 'pinned', 'collected', 'passed', 'ok'}
PHASES = [['setup', 'passed'], ['call', 'passed'], ['teardown', 'passed']]
PYTEST_RECORD = {'exit', 'rows', 'outcomes', 'bad_collection', 'deselected'}
UNITTEST_RECORD = {'file', 'loaded', 'broken', 'loader_errors', 'ran', 'passed', 'failures', 'errors', 'skipped',
                   'expected_failures', 'unexpected_successes', 'success'}
# The payments test parametrizes three wrong-binding cases with str(uuid4()) at collection time, so those
# three ids carry a fresh UUID in every session. Only that UUID, in only those cases of only that file, is
# replaced by a fixed token; every other id and every other character is compared exactly.
PER_RUN_UUID_PATH = 'tests/lanes/L13/orders/test_payments.py'
PER_RUN_UUID_CASE = re.compile(r'(test_signed_wrong_binding_cannot_pay\[(?:buyer_id|order_id|quote_id)-)'
                               r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\]')


# The manifest.

def tree_path(value, prefix, pattern=None):
    """A normalized relative path in the tree under prefix, or a ValueError."""
    require(isinstance(value, str) and value.startswith(prefix) and value == posixpath.normpath(value)
            and '..' not in value.split('/') and '\\' not in value and (pattern is None or pattern.fullmatch(value)),
            f'pinned-tests.json: {value!r} is not a path under {prefix} of the expected form')
    return value


def text(value):
    return isinstance(value, str) and value != ''


def valid_test(kind, test):
    if kind in ('lane', 'service'):
        return isinstance(test, list) and len(test) == 2 and isinstance(test[0], str) and text(test[1])
    if kind == 'unittest':
        return text(test)
    return (isinstance(test, list) and len(test) == 2 and isinstance(test[0], list)
            and all(text(n) for n in test[0]) and text(test[1]))


def stable(file, classname, name):
    """The pytest identity compared across sessions: exact, but for the one per-session UUID."""
    match = PER_RUN_UUID_CASE.fullmatch(name) if file == PER_RUN_UUID_PATH else None
    return f"{classname}::{match[1] + '<uuid4>]' if match else name}"


def case_id(entry, test):
    """One string per case, the form the report and the check job compare."""
    if entry['kind'] in ('lane', 'service'):
        return stable(entry['file'], test[0], test[1])
    if entry['kind'] == 'unittest':
        return test
    return ' > '.join([*test[0], test[1]])


def wanted(entry):
    return [case_id(entry, t) for t in entry['tests']]


def load(raw):
    """The checked contents of pinned-tests.json; any other shape is a ValueError."""
    data = strict_json(raw)
    require(isinstance(data, dict) and set(data) == TOP and type(data['schema']) is int and data['schema'] == 2,
            'pinned-tests.json: unknown schema or fields')
    require(isinstance(data['about'], str) and isinstance(data['branch'], str) and BRANCH.fullmatch(data['branch']),
            'pinned-tests.json: the branch is not a batch group branch')
    m = data['pricing_migration']
    require(isinstance(m, dict) and set(m) == MIGRATION, 'pinned-tests.json: unknown Pricing migration fields')
    tree_path(m['file'], 'services/pricing/', re.compile(r'.+\.sql'))
    require(all(isinstance(m[k], str) and HEX64.fullmatch(m[k]) for k in ('sha256', 'rejected_sha256'))
            and m['sha256'] != m['rejected_sha256'] and isinstance(m['step'], str) and STEP.fullmatch(m['step']),
            'pinned-tests.json: unreadable Pricing migration pins')
    files = data['files']
    require(isinstance(files, list) and files, 'pinned-tests.json: no files')
    seen = set()
    for entry in files:
        require(isinstance(entry, dict) and entry.get('kind') in FIELDS and set(entry) == FIELDS[entry['kind']],
                f'pinned-tests.json: unknown kind or fields in {entry!r:.120}')
        kind, name = entry['kind'], entry['file']
        if kind in ('lane', 'service'):
            require(entry['service'] in NAMES, f'pinned-tests.json: {name}: unknown service {entry["service"]!r}')
        if kind == 'lane':
            tree_path(name, 'tests/lanes/', re.compile(r'.+\.py'))
        elif kind == 'service':
            tree_path(name, f"services/{entry['service']}/", re.compile(r'.+\.py'))
        elif kind == 'unittest':
            tree_path(name, 'tests/', re.compile(r'.+\.py'))
        else:
            tree_path(name, 'web/', WEB_TEST)
            tree_path(entry['config'], 'web/', re.compile(r'(.+/)?vitest\.config\.[cm]?[jt]s'))
        require(name not in seen, f'pinned-tests.json: {name} is listed twice')
        seen.add(name)
        require(isinstance(entry['sha256'], str) and HEX64.fullmatch(entry['sha256']),
                f'pinned-tests.json: {name}: unreadable sha256')
        tests = entry['tests']
        require(isinstance(tests, list) and tests and all(valid_test(kind, t) for t in tests),
                f'pinned-tests.json: {name}: no cases or an unreadable case')
        ids = wanted(entry)
        require(len(set(ids)) == len(ids), f'pinned-tests.json: {name}: a case is pinned twice')
    require(type(data['cases']) is int and data['cases'] == sum(len(f['tests']) for f in files),
            'pinned-tests.json: the case count does not add up')
    return data


def git(*args):
    result = subprocess.run(['git', '-C', str(ROOT), *args], capture_output=True)
    require(result.returncode == 0, f"git {' '.join(args)} failed")
    return result.stdout


def committed_manifest(path=PINNED):
    """pinned-tests.json as committed in the tested commit: its checked contents, sha256 and the commit."""
    raw = path.read_bytes()
    spec = 'HEAD:' + path.relative_to(ROOT).as_posix()
    require(git('cat-file', 'blob', spec) == raw, 'pinned-tests.json differs from the copy in the tested commit')
    head = git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip()
    return load(raw), hashlib.sha256(raw).hexdigest(), head


# Running one process.

def service_environment(service, work, lane_folder=None):
    """The service's runtime, modules, packaged contracts and database, as its own tests use them."""
    contracts = package_contracts(service, work)
    runtime = ROOT / 'services' / service / 'runtime'
    database, owner = database_urls(service)
    paths = [runtime, runtime.parent, contracts, *SHARED]
    if lane_folder:
        # A lane test's `from conftest import ...` must find its own lane conftest first.
        paths.insert(0, lane_folder)
    env = common_environment()
    env.update(
        PATH=f'{Path(sys.executable).parent}:/usr/lib/postgresql/17/bin:/usr/bin:/bin', HOME=str(work),
        TMPDIR=str(work), PYTHONPATH=':'.join(map(str, paths)), TEST_RUNTIME_URL=database,
        BT_DATABASE_URL=database, OWNER_URL=owner, BT_SERVICE_NAME=service,
        BT_MODULES_PATH=str(runtime.parent / 'modules'))
    if not lane_folder:
        env['PYTEST_DISABLE_PLUGIN_AUTOLOAD'] = '1'
    return env


def run(command, cwd, env, log, limit=LIMIT):
    print(f'$ {" ".join(map(str, command))}', flush=True)
    try:
        with log.open('w') as stream:
            code = subprocess.run(command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT,
                                  timeout=limit).returncode
    except subprocess.TimeoutExpired:
        code = f'timed out after {limit} seconds'
    lines = log.read_text(errors='replace').splitlines()
    print('\n'.join(lines[-40:]), flush=True)
    return code


def record(path, what, code):
    require(path.is_file(), f'{what} wrote no record (exit {code})')
    return path.read_bytes()


# The Pricing migration check.

def migration(spec, work):
    """Apply the Pricing migrations to the fresh Pricing database and read back the pinned step."""
    found = dict(file=spec['file'], sha256='', checksum='', ok=False)
    sql = ROOT / spec['file']
    require(sql.is_file(), f"Pricing migration {spec['file']} is not in this tree")
    found['sha256'] = hashlib.sha256(sql.read_bytes()).hexdigest()
    require(found['sha256'] == spec['sha256'], f"Pricing migration {spec['file']} differs from its pinned sha256")
    env = service_environment('pricing', work)
    psql = shutil.which('psql', path=env['PATH'])
    require(psql, 'psql is not on the path')

    def query(statement):
        result = subprocess.run([psql, '-X', '-v', 'ON_ERROR_STOP=1', '-d', 'bt_pricing', '-Atc', statement], env=env,
                                capture_output=True, text=True, timeout=60)
        require(result.returncode == 0, f'psql failed: {result.stderr.strip()[-300:]}')
        return result.stdout.strip()

    require(query("SELECT to_regclass('public.migration_ledger') IS NULL") == 't',
            'the Pricing database already has a migration ledger, so it is not fresh')
    code = run([sys.executable, '-m', 'service_app.migrate'], ROOT / 'services/pricing/runtime',
               dict(env, BT_DATABASE_URL=env['OWNER_URL']), work / 'migration.log', MIGRATION_LIMIT)
    require(code == 0, f'the Pricing migrations did not apply (exit {code})')
    found['checksum'] = query(f"SELECT checksum FROM migration_ledger WHERE step_id='{spec['step']}'")
    require(found['checksum'] == spec['sha256'] and found['checksum'] != spec['rejected_sha256'],
            f"the ledger holds {found['checksum'] or 'no checksum'} for {spec['step']}, not the pinned one")
    found['ok'] = True
    return found


# pytest files.

def pytest_phase(mode, output, *args):
    """Runs in a fresh interpreter: one pytest session that records every item and every phase outcome."""
    loader = importlib.util.spec_from_file_location('bt_ci_collector', HERE / 'services.py')
    module = importlib.util.module_from_spec(loader)
    loader.loader.exec_module(module)
    # As python -m pytest would: the working folder first, then PYTHONPATH, and none of the CI helpers.
    sys.path[:] = [p for p in sys.path if Path(p or '.').resolve() != HERE]
    sys.path.insert(0, os.getcwd())
    import pytest
    collector = module.Collector()
    code = int(pytest.main(list(args), plugins=[collector]))
    Path(output).write_text(json.dumps(dict(exit=code, rows=collector.rows, outcomes=collector.outcomes,
                                            bad_collection=collector.bad_collection,
                                            deselected=collector.deselected)))
    return code


def junit_identity(node):
    """The (classname, name) pytest's xunit1 report gives a node id."""
    address, bracket, params = node.partition('[')
    parts = address.split('::')
    return '.'.join([re.sub(r'\.py$', '', parts[0].replace('/', '.')), *parts[1:-1]]), parts[-1] + bracket + params


def pytest_nodes(raw, mode, entry, code):
    """The node ids a session record holds, each checked against its file, class and function."""
    name = entry['file']
    r = strict_json(raw)
    require(isinstance(r, dict) and set(r) == PYTEST_RECORD, f'the {mode} record has unknown fields')
    require(type(r['exit']) is int and r['exit'] == 0 and code == 0,
            f"the {mode} session exited {r['exit']} (process exit {code})")
    require(r['bad_collection'] == [], f"the {mode} session had collection errors: {r['bad_collection']!r:.200}")
    require(type(r['deselected']) is int and r['deselected'] == 0, f'the {mode} session deselected tests')
    rows = r['rows']
    require(isinstance(rows, list) and rows, f'the {mode} session collected nothing')
    first = '' if entry['kind'] == 'lane' else name
    nodes = []
    for row in rows:
        require(isinstance(row, list) and len(row) == 4 and all(isinstance(v, str) for v in row),
                f'the {mode} record has an unreadable item')
        node, file, cls, function = row
        require(file == name, f'the {mode} session collected {node} from another file')
        parts = node.partition('[')[0].split('::')
        require(len(parts) >= 2 and parts[0] == first and parts[1:-1] == (cls.split('.') if cls else [])
                and parts[-1] == function, f'the node id {node} does not match its class and function')
        nodes.append(node)
    require(len(set(nodes)) == len(nodes), f'the {mode} session collected a node twice')
    outcomes = r['outcomes']
    require(isinstance(outcomes, dict), f'the {mode} record has unreadable outcomes')
    if mode == 'collect':
        require(outcomes == {}, 'the collect session ran tests')
    else:
        require(set(outcomes) == set(nodes), 'the run session has outcomes for other nodes than it collected')
        bad = sorted(n for n, phases in outcomes.items() if phases != PHASES)
        require(not bad, f'{len(bad)} not passed in setup, call and teardown, first '
                         f'{[(n, outcomes[n]) for n in bad[:1]]!r:.300}')
    return nodes


def junit_time(value):
    return value is None or re.fullmatch(r'[0-9]{1,6}(?:\.[0-9]{1,9})?', value) is not None and float(value) <= 3600


def junit_rows(raw):
    """The testcase rows of a pytest xunit1 report with no failure, error, skip or unknown element."""
    raw = raw.decode('utf-8')
    require('\x00' not in raw and '<!DOCTYPE' not in raw.upper() and '<!ENTITY' not in raw.upper(),
            'unsupported JUnit declarations')
    xml = ET.fromstring(raw)
    require(xml.tag == 'testsuites' and len(xml) == 1 and xml[0].tag == 'testsuite', 'unexpected JUnit structure')
    require(set(xml.attrib) <= {'name'}, 'unknown JUnit root attributes')
    suite = xml[0]
    require(set(suite.attrib) <= {'name', 'errors', 'failures', 'skipped', 'tests', 'time', 'timestamp', 'hostname'}
            and junit_time(suite.get('time')), 'unknown JUnit suite attributes')
    cases = list(suite)
    require(cases and all(r.tag == 'testcase' for r in cases), 'no JUnit cases, or unknown suite elements')
    for attr, tag in (('failures', 'failure'), ('errors', 'error'), ('skipped', 'skipped')):
        actual = sum(r.find(tag) is not None for r in cases)
        require(suite.get(attr) == str(actual), f'the JUnit {attr} total does not match its cases')
        require(actual == 0, f'the JUnit report has {actual} {attr}')
    require(suite.get('tests') == str(len(cases)), 'the JUnit tests total does not match its cases')
    for row in cases:
        require(set(row.attrib) <= {'classname', 'name', 'file', 'line', 'time'} and row.get('classname') is not None
                and row.get('name') and row.get('file') and junit_time(row.get('time'))
                and (row.get('line') is None or re.fullmatch(r'0|[1-9][0-9]{0,7}', row.get('line')) is not None),
                'unknown or incomplete JUnit testcase attributes')
        require(all(child.tag in {'system-out', 'system-err'} and not child.attrib and not list(child) for child in row)
                and len({child.tag for child in row}) == len(row) and not (row.text or '').strip(),
                'an unknown or contradictory JUnit testcase outcome element')
    return cases


def run_pytest(entry, work, tag):
    service, name = entry['service'], entry['file']
    runtime = ROOT / 'services' / service / 'runtime'
    xml = work / f'{tag}.xml'
    common = ['-q', '--import-mode=importlib', '-p', 'no:cacheprovider']
    if entry['kind'] == 'lane':
        env = service_environment(service, work, ROOT / name.rpartition('/')[0])
        head = ['-c', str(runtime / 'pyproject.toml'), '-p', 'bt_runtime.testing']
        target, cwd = name, ROOT
    else:
        env = service_environment(service, work)
        head = ['-c', str(runtime / 'pyproject.toml'), '--rootdir=' + str(ROOT), '-p', 'pytest_asyncio.plugin']
        target, cwd = str(ROOT / name), runtime
    sessions = {}
    for mode, extra in (('collect', ['--collect-only']),
                        ('run', ['-o', 'junit_family=xunit1', '--junitxml=' + str(xml)])):
        out = work / f'{tag}-{mode}.json'
        for stale in (out, xml):
            stale.unlink(missing_ok=True)
        code = run([sys.executable, '-P', __file__, '--pytest-phase', mode, str(out), *head, *common, *extra, target],
                   cwd, env, work / f'{tag}-{mode}.log')
        sessions[mode] = pytest_nodes(record(out, f'the {mode} session', code), mode, entry, code)
    collected = [stable(name, *junit_identity(n)) for n in sessions['collect']]
    ran = [stable(name, *junit_identity(n)) for n in sessions['run']]
    require(collected == ran, f'the run session ran other tests than the collect session collected: '
                              f'{sorted(set(collected) ^ set(ran))[:3]}')
    reported = []
    for row in junit_rows(record(xml, 'the run session JUnit report', 0)):
        loc = row.get('file')
        require(not loc.startswith('/'), 'the JUnit report gives an absolute file')
        path = posixpath.normpath(posixpath.join('services', service, 'runtime', loc) if entry['kind'] == 'lane' else loc)
        require(path == name, f'the JUnit report names another file {loc}')
        reported.append((row.get('classname'), row.get('name')))
    require(len(set(reported)) == len(reported), 'the JUnit report names a case twice')
    require(Counter(reported) == Counter(junit_identity(n) for n in sessions['run']),
            'the JUnit report and the run session name different cases')
    return collected, ran


# unittest files.

def flatten(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from flatten(test)
        else:
            yield test


def unittest_child(file, output):
    """Runs in a fresh interpreter: discovery of exactly one file, every loaded test and every outcome."""
    class Cases(unittest.TextTestResult):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.passed = []

        def addSuccess(self, test):
            super().addSuccess(test)
            self.passed.append(test.id())

    # -I ignores PYTHONPATH, so its folders go on the import path here, as lanes.py does.
    sys.path[:] = [p for p in sys.path if Path(p or '.').resolve() != HERE]
    sys.path[0:0] = [p for p in os.environ.get('PYTHONPATH', '').split(':') if p]
    os.chdir(ROOT)
    path = ROOT / file
    loader = unittest.TestLoader()
    suite = loader.discover(str(path.parent), pattern=path.name)
    tests = list(flatten(suite))
    r = unittest.TextTestRunner(verbosity=2, resultclass=Cases).run(suite)
    ids = lambda items: [t.id() for t, _ in items]  # noqa: E731
    Path(output).write_text(json.dumps(dict(
        file=str(path), loaded=[t.id() for t in tests],
        broken=[t.id() for t in tests if isinstance(t, unittest.loader._FailedTest)],
        loader_errors=len(loader.errors), ran=r.testsRun, passed=r.passed, failures=ids(r.failures),
        errors=ids(r.errors), skipped=ids(r.skipped), expected_failures=ids(r.expectedFailures),
        unexpected_successes=[t.id() for t in r.unexpectedSuccesses], success=r.wasSuccessful())))
    return 0 if r.wasSuccessful() else 1


def run_unittest(entry, work, tag):
    contracts = package_contracts(None, work)
    env = common_environment()
    env.update(PATH=f'{Path(sys.executable).parent}:/usr/bin:/bin', HOME=str(work), TMPDIR=str(work),
               PYTHONPATH=':'.join(map(str, [contracts, *SHARED])))
    output = work / f'{tag}.json'
    output.unlink(missing_ok=True)
    code = run([sys.executable, '-I', '-B', __file__, '--unittest', entry['file'], str(output)], ROOT, env,
               work / f'{tag}.log')
    r = strict_json(record(output, 'unittest', code))
    require(isinstance(r, dict) and set(r) == UNITTEST_RECORD, 'the unittest record has unknown fields')
    require(r['file'] == str(ROOT / entry['file']), 'the unittest record names another file')
    lists = ('loaded', 'broken', 'passed', 'failures', 'errors', 'skipped', 'expected_failures', 'unexpected_successes')
    require(all(isinstance(r[k], list) and all(isinstance(i, str) for i in r[k]) for k in lists)
            and type(r['ran']) is int and type(r['loader_errors']) is int, 'the unittest record is unreadable')
    require(not r['broken'] and r['loader_errors'] == 0, f"unittest could not load {r['broken'][:3]}")
    loaded = r['loaded']
    require(loaded and len(set(loaded)) == len(loaded), 'unittest loaded no test, or one test twice')
    not_passed = {k: r[k] for k in lists[3:] if r[k]}
    require(not not_passed, f'not passed: {not_passed!r:.300}')
    require(r['ran'] == len(loaded) and Counter(r['passed']) == Counter(loaded),
            f"unittest loaded {len(loaded)}, ran {r['ran']} and passed {len(r['passed'])}")
    require(r['success'] is True and code == 0, f'unittest did not succeed (exit {code})')
    return loaded, r['passed']


# Vitest files.

def bounded(value, maximum):
    return type(value) in (int, float) and math.isfinite(value) and 0 <= value <= maximum


def vitest_nodes(record, file):
    """Every file and assertion of a Vitest JSON report of one file, all passed and consistent; never a
    pass-only projection."""
    require(isinstance(record, dict) and isinstance(record.get('testResults'), list)
            and len(record['testResults']) == 1, 'the Vitest report does not hold exactly one file')
    f = record['testResults'][0]
    counted = {'numPassingTests', 'numFailingTests', 'numPendingTests', 'numTodoTests', 'numPassedTests',
               'numFailedTests', 'numTotalTests'}
    require(isinstance(f, dict) and set(f) <= {'name', 'assertionResults', 'status', 'message', 'startTime',
                                                'endTime'} | counted
            and f.get('name') == file and isinstance(f.get('assertionResults'), list) and f['assertionResults']
            and f.get('status') == 'passed' and f.get('message') == ''
            and all(k not in f or bounded(f[k], 4_102_444_800_000) for k in ('startTime', 'endTime'))
            and ('startTime' not in f or 'endTime' not in f or f['startTime'] <= f['endTime']),
            'the Vitest file is another file, empty or not passed')
    observed, chains, ancestry = [], set(), 0
    for case in f['assertionResults']:
        require(isinstance(case, dict) and set(case) <= {'status', 'failureMessages', 'ancestorTitles', 'title',
                                                         'fullName', 'meta', 'duration'}
                and case.get('status') == 'passed' and case.get('failureMessages') == []
                and ('meta' not in case or case['meta'] == {})
                and ('duration' not in case or bounded(case['duration'], 3_600_000)),
                f'a Vitest assertion is not passed or is contradictory: {case!r:.200}')
        names, title = case.get('ancestorTitles'), case.get('title')
        require(isinstance(names, list) and all(text(n) for n in names) and text(title),
                'an unidentified Vitest assertion')
        require('fullName' not in case or case['fullName'] == ' '.join([*names, title]),
                'a Vitest assertion with a contradictory full name')
        observed.append(' > '.join([*names, title]))
        chains.update(tuple(names[:depth]) for depth in range(1, len(names) + 1))
        ancestry += len(names)
    n = len(observed)
    for key, value in (('numPassingTests', n), ('numFailingTests', 0), ('numPendingTests', 0), ('numTodoTests', 0),
                       ('numPassedTests', n), ('numFailedTests', 0), ('numTotalTests', n)):
        require(key not in f or (type(f[key]) is int and f[key] == value), 'contradictory Vitest file totals')
    required = {'numTotalTests': n, 'numPassedTests': n, 'numFailedTests': 0, 'numPendingTests': 0,
                'numTodoTests': 0, 'numPendingTestSuites': 0, 'numFailedTestSuites': 0}
    suites = ('numTotalTestSuites', 'numPassedTestSuites')
    # Vitest counts the file and every describe block in it as suites; a passing file has no empty
    # describe, so the total lies between 1 plus the distinct describe chains and 1 plus every ancestor count.
    require(set(record) <= set(required) | set(suites) | {'success', 'testResults', 'snapshot', 'startTime'}
            and set(required) | set(suites) <= set(record) and record['success'] is True
            and ('startTime' not in record or bounded(record['startTime'], 4_102_444_800_000))
            and all(type(record[k]) is int and record[k] == value for k, value in required.items())
            and all(type(record[k]) is int for k in suites)
            and record['numPassedTestSuites'] == record['numTotalTestSuites']
            and 1 + len(chains) <= record['numTotalTestSuites'] <= 1 + ancestry, 'contradictory Vitest totals')
    if 'snapshot' in record:
        s = record['snapshot']
        require(isinstance(s, dict) and set(s) <= {'added', 'failure', 'filesAdded', 'filesRemoved',
                                                   'filesRemovedList', 'filesUnmatched', 'filesUpdated', 'matched',
                                                   'total', 'unchecked', 'uncheckedKeysByFile', 'unmatched',
                                                   'updated', 'didUpdate'}
                and s.get('failure') is False and s.get('didUpdate') is False
                and all(type(s.get(k)) is int and s[k] == 0 for k in ('added', 'filesAdded', 'filesRemoved',
                                                                      'filesUnmatched', 'filesUpdated', 'unchecked',
                                                                      'unmatched', 'updated'))
                and all(s.get(k) == [] for k in ('filesRemovedList', 'uncheckedKeysByFile'))
                and type(s.get('matched')) is int and type(s.get('total')) is int
                and 0 <= s['matched'] == s['total'] <= 1_000_000, 'contradictory or changed Vitest snapshots')
    return observed


def vitest_listing(raw, file):
    rows = strict_json(raw)
    require(isinstance(rows, list) and rows, 'the Vitest listing is empty')
    names = []
    for row in rows:
        require(isinstance(row, dict) and set(row) <= {'name', 'file', 'projectName', 'location'}
                and text(row.get('name')) and row.get('file') == file
                and isinstance(row.get('projectName', ''), str), f'an unreadable or foreign Vitest listing row {row!r:.200}')
        names.append(row['name'])
    return names


def run_vitest(entry, work, tag):
    file = str((ROOT / entry['file']).resolve())
    web = lambda p: os.path.relpath(ROOT / p, WEB)  # noqa: E731
    vitest = str(WEB / 'node_modules/.bin/vitest')
    listing, output = work / f'{tag}.list.json', work / f'{tag}.json'
    for stale in (listing, output):
        stale.unlink(missing_ok=True)
    code = run([vitest, 'list', '--config', web(entry['config']), '--json=' + str(listing), web(entry['file'])],
               WEB, None, work / f'{tag}.list.log')
    require(code == 0, f'vitest list exited {code}')
    listed = vitest_listing(record(listing, 'vitest list', code), file)
    code = run([vitest, 'run', '--config', web(entry['config']), '--reporter=json', '--outputFile=' + str(output),
                web(entry['file'])], WEB, None, work / f'{tag}.log')
    require(code == 0, f'vitest run exited {code}')
    ran = vitest_nodes(strict_json(record(output, 'vitest run', code)), file)
    require(Counter(listed) == Counter(ran), f'the run and the listing differ: {sorted(set(listed) ^ set(ran))[:3]}')
    return listed, ran


RUNNERS = {'lane': run_pytest, 'service': run_pytest, 'unittest': run_unittest, 'vitest': run_vitest}


def judge(entry, collected, passed):
    """Exactly the pinned cases, each once, collected and passed."""
    pinned = Counter(wanted(entry))
    for what, ids in (('collected', collected), ('passed', passed)):
        found = Counter(ids)
        missing, extra = sorted(pinned - found), sorted(found - pinned)
        twice = sorted(i for i, n in found.items() if n > 1)
        require(not (missing or extra or twice),
                f'{what}: {len(missing)} pinned cases missing, first {missing[:3]}; {len(extra)} cases the pin does '
                f'not name, first {extra[:3]}; more than once {twice[:3]}')


def main(report):
    head = branch = digest = ''
    migrated = dict(file='', sha256='', checksum='', ok=False)
    results, problems, files = [], [], []
    try:
        data, digest, head = committed_manifest()
        branch, files = data['branch'], data['files']
        tested = os.environ.get('BT_CI_BRANCH', '')
        require(tested == branch, f"the tested branch {tested or '(none)'} is not {branch}, "
                                  'the branch pinned-tests.json belongs to')
    except Exception as error:  # noqa: BLE001 - an unreadable or foreign manifest is a red check
        return write_report(report, 'pinned', False, [f'no pinned proof was made: {error}'], head=head, branch=branch,
                            manifest_sha256=digest, migration=migrated, files=len(files), cases=0, passed=0,
                            results=[])
    work = work_dir('pinned')
    print('::group::Pricing migration', flush=True)
    try:
        migrated = migration(data['pricing_migration'], work)
    except Exception as error:  # noqa: BLE001 - any failure is a red check
        problems.append(f'Pricing migration: {error}')
        migrated = dict(migrated, file=data['pricing_migration']['file'])
    print(f"Pricing migration: {'applied with the pinned checksum' if migrated['ok'] else 'FAILED'}", flush=True)
    print('::endgroup::', flush=True)
    for index, entry in enumerate(files):
        name, kind = entry['file'], entry['kind']
        print(f"::group::{kind} {entry.get('service', '')} {name}", flush=True)
        collected, passed, ok = [], [], False
        try:
            path = ROOT / name
            require(path.is_file(), 'not in this tree')
            require(hashlib.sha256(path.read_bytes()).hexdigest() == entry['sha256'], 'differs from its pinned sha256')
            collected, passed = RUNNERS[kind](entry, work, f'{index:02d}')
            judge(entry, collected, passed)
            ok = True
        except Exception as error:  # noqa: BLE001 - any failure is a red check
            problems.append(f'{name}: {error}')
        print(f"{name}: {'all' if ok else 'not all'} {len(entry['tests'])} pinned cases collected and passed",
              flush=True)
        print('::endgroup::', flush=True)
        results.append(dict(file=name, kind=kind, service=entry.get('service', ''), config=entry.get('config', ''),
                            sha256=entry['sha256'], pinned=len(entry['tests']), collected=len(collected),
                            passed=sorted(passed) if ok else [], ok=ok))
    cases = sum(len(f['tests']) for f in files)
    total = sum(len(r['passed']) for r in results)
    ok = not problems and migrated['ok'] and total == cases and all(r['ok'] for r in results)
    return write_report(report, 'pinned', ok, problems, head=head, branch=branch, manifest_sha256=digest,
                        migration=migrated, files=len(files), cases=cases, passed=total, results=results)


if __name__ == '__main__':
    if sys.argv[1] == '--pytest-phase':
        sys.exit(pytest_phase(*sys.argv[2:]))
    if sys.argv[1] == '--unittest':
        sys.exit(unittest_child(*sys.argv[2:4]))
    sys.exit(main(sys.argv[1]))
