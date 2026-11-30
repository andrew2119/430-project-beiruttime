"""The whole browser suite, split by spec file over a fixed number of machines.

browser_shard.py run <engine> <shard> <of> <out-dir>
    Lists every test of web/playwright.config.ts, splits the spec files of the engine's
    projects into <of> groups of about equal test count, starts the stack, runs group
    <shard> and writes <out-dir>/shard-<engine>-<shard>.json.
browser_shard.py verify <reports-dir>
    Fails unless every group reported and passed, every spec file ran in exactly one group
    of its engine, and every listed test ran exactly once.

Every machine computes the same split from the same tree, so no list of specs is kept by
hand and a new spec joins on the next run.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'web'
SPECS = WEB / 'tests/browser'
ENGINES = {
    'chromium': ('desktop-chromium', 'phone-chromium', 'reduced-motion'),
    'webkit': ('phone-webkit', 'desktop-webkit'),
}
SHARDS = {'chromium': 6, 'webkit': 2}
RUN_SECONDS = 50 * 60


def walk(suite, titles=()):
    """Every (spec, test) of a Playwright JSON report, each spec named by all the titles above it."""
    here = (*titles, suite.get('title', ''))
    for spec in suite.get('specs', []):
        name = ' > '.join((*here, spec['title']))
        for test in spec.get('tests', []):
            yield dict(spec, name=name), test
    for child in suite.get('suites', []):
        yield from walk(child, here)


def tests_of(report):
    return [pair for suite in report.get('suites', []) for pair in walk(suite)]


def key(spec, test):
    """One test in one project; the report's own ids change with the projects asked for."""
    return f"{test['projectName']} {spec['file']}:{spec['line']} {spec['name']}"


def listing(env, folder):
    """Every test the config knows, from Playwright's own list."""
    target = folder / 'list.json'
    subprocess.run(['pnpm', 'exec', 'playwright', 'test', '--list', '--reporter=json'], cwd=WEB, check=True,
                   timeout=300, env=dict(env, PLAYWRIGHT_JSON_OUTPUT_NAME=str(target)))
    report = json.loads(target.read_text(encoding='utf-8'))
    if report.get('errors'):
        raise SystemExit(f"Playwright could not list the specs: {report['errors'][:3]}")
    return tests_of(report)


def split(weights, count):
    """Give each file to the lightest group, heaviest file first."""
    groups = [[] for _ in range(count)]
    totals = [0] * count
    for name in sorted(weights, key=lambda name: (-weights[name], name)):
        lightest = totals.index(min(totals))
        groups[lightest].append(name)
        totals[lightest] += weights[name]
    return groups


def on_disk():
    return sorted(path.relative_to(SPECS).as_posix() for pattern in ('*.spec.ts', '*.visual.ts')
                  for path in SPECS.rglob(pattern))


def summarize(lines):
    target = os.environ.get('GITHUB_STEP_SUMMARY')
    if target:
        with open(target, 'a', encoding='utf-8') as stream:
            stream.write('\n'.join(lines) + '\n')


def run(engine, shard, count, folder):
    from bt_ci import ORIGIN, SHARED, common_environment, work_dir
    from stage import browser_leftovers
    import stack

    if count != SHARDS[engine] or not 1 <= shard <= count:
        raise SystemExit(f'{engine} has {SHARDS[engine]} groups, not group {shard} of {count}')
    folder.mkdir(parents=True, exist_ok=True)
    state = work_dir(f'run-{engine}-{shard}')
    temp = work_dir(f'tmp-{engine}-{shard}')
    env = dict(os.environ, **common_environment(), TMPDIR=str(temp), CI='1', PLAYWRIGHT_BASE_URL=ORIGIN)
    every = listing(env, temp)
    known = {name for names in ENGINES.values() for name in names}
    unknown = sorted({test['projectName'] for _, test in every} - known)
    if unknown:
        raise SystemExit(f'projects in no group: {unknown}')
    mine = [(spec, test) for spec, test in every if test['projectName'] in ENGINES[engine]]
    weights = {}
    for spec, _ in mine:
        weights[spec['file']] = weights.get(spec['file'], 0) + 1
    assigned = sorted(split(weights, count)[shard - 1])
    if not assigned:
        raise SystemExit(f'{engine} group {shard} has no spec file')
    expected = sum(weights[name] for name in assigned)
    print(f'{engine} group {shard} of {count}: {len(assigned)} of {len(weights)} spec files, {expected} tests',
          flush=True)
    results = WEB / 'test-results/results.json'
    results.unlink(missing_ok=True)
    problems, code = [], None
    started = time.monotonic()
    try:
        stack.start(state)
        run_env = dict(env, PYTHONPATH=':'.join(map(str, [state / 'contracts', *SHARED])))
        command = ['pnpm', 'exec', 'playwright', 'test', *[f'--project={name}' for name in ENGINES[engine]],
                   *[f'tests/browser/{re.escape(name)}$' for name in assigned]]
        try:
            code = subprocess.run(command, cwd=WEB, env=run_env, timeout=RUN_SECONDS).returncode
        except subprocess.TimeoutExpired:
            problems.append(f'the specs did not finish within {RUN_SECONDS // 60} minutes')
        if code != 0:
            browser_leftovers(temp)
    except Exception as error:
        problems.append(f'stack: {str(error)[:300]}')
    finally:
        try:
            stack.stop(state)
        except BaseException as error:
            problems.append(f'stack stop: {str(error)[:300]}')
    try:
        report = json.loads(results.read_text(encoding='utf-8'))
    except (OSError, ValueError):
        report = {}
        problems.append(f'Playwright wrote no report (exit {code})')
    ran, failed, skipped = [], [], 0
    for spec, test in tests_of(report):
        if not test.get('results'):
            continue
        ran.append(key(spec, test))
        skipped += test['status'] == 'skipped'
        if test['status'] not in ('expected', 'skipped'):
            last = test['results'][-1]
            errors = last.get('errors') or [last.get('error') or {}]
            text = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', str(errors[0].get('message', last.get('status'))))
            failed.append(dict(file=spec['file'], project=test['projectName'], title=spec['name'],
                               error=' '.join(text.split())[:400]))
    listed = sorted(key(spec, test) for spec, test in mine)
    wanted = {key(spec, test) for spec, test in mine if spec['file'] in assigned}
    missing = wanted - set(ran)
    if missing:
        problems.append(f'{len(missing)} listed tests did not run')
    if set(ran) - wanted:
        problems.append(f'{len(set(ran) - wanted)} tests ran that this group does not own')
    for error in report.get('errors', [])[:5]:
        problems.append(f"Playwright: {str(error.get('message', error))[:300]}")
    if code != 0 and not failed and not problems:
        problems.append(f'Playwright exited {code}')
    result = dict(engine=engine, shard=shard, of=count, ok=code == 0 and not failed and not problems,
                  files=sorted(weights), listed=listed, assigned=assigned, ran=sorted(ran), skipped=skipped,
                  failed=failed, problems=problems, seconds=round(time.monotonic() - started))
    (folder / f'shard-{engine}-{shard}.json').write_text(json.dumps(result, indent=1) + '\n', encoding='utf-8')
    lines = [f'## Browser specs: {engine} group {shard} of {count}', '',
             f"{len(ran) - skipped} of {expected} tests ran in {len(assigned)} spec files, {skipped} skipped, "
             f"{len(failed)} failed ({result['seconds']}s).", '']
    lines += [f'- {problem}' for problem in problems]
    for item in failed[:60]:
        cells = [item['file'], item['project'], item['title'], item['error']]
        lines.append('- ' + ' / '.join(cell.replace('\n', ' ') for cell in cells))
        print(f"::error title=Browser spec::{item['file']} ({item['project']}): {item['title'][:200]}: "
              f"{item['error'][:300]}")
    summarize(lines)
    for problem in problems:
        print(f'::error title=Browser specs::{problem}')
    return 0 if result['ok'] else 1


def verify(folder):
    reports = [json.loads(path.read_text(encoding='utf-8')) for path in sorted(folder.rglob('shard-*.json'))]
    problems, lines = [], ['## Frontend gate: browser specs', '']
    for engine, count in SHARDS.items():
        mine = [report for report in reports if report['engine'] == engine]
        got = sorted(report['shard'] for report in mine)
        if got != list(range(1, count + 1)):
            problems.append(f'{engine}: groups {got} reported, expected 1 to {count}')
        if not mine:
            continue
        files, listed = mine[0]['files'], mine[0]['listed']
        if any(report['files'] != files or report['listed'] != listed for report in mine):
            problems.append(f'{engine}: the groups listed different tests')
        assigned = [name for report in mine for name in report['assigned']]
        for name in sorted(set(assigned)):
            if assigned.count(name) > 1:
                problems.append(f'{engine}: {name} ran in more than one group')
        for name in sorted(set(files) - set(assigned)):
            problems.append(f'{engine}: {name} ran in no group')
        ran = [item for report in mine for item in report['ran']]
        if len(ran) != len(set(ran)):
            problems.append(f'{engine}: a test ran more than once')
        if set(listed) - set(ran):
            problems.append(f'{engine}: {len(set(listed) - set(ran))} listed tests did not run')
        if engine == 'chromium' and files != on_disk():
            problems.append(f'chromium: spec files on disk and listed differ: '
                            f'{sorted(set(on_disk()) ^ set(files))[:10]}')
        for report in mine:
            if not report['ok']:
                problems.append(f"{engine} group {report['shard']}: {len(report['failed'])} failed tests, "
                                f"{len(report['problems'])} other problems")
        skipped = sum(report['skipped'] for report in mine)
        lines.append(f'{engine}: {len(files)} spec files, {len(set(ran)) - skipped} of {len(listed)} tests ran in '
                     f'{len(mine)} groups, {skipped} skipped by the specs, '
                     f'{sum(len(report["failed"]) for report in mine)} failed.')
    lines += ['', *[f'- {problem}' for problem in problems]]
    summarize(lines)
    print('\n'.join(lines))
    for problem in problems:
        print(f'::error title=Frontend gate::{problem}')
    return 0 if not problems else 1


if __name__ == '__main__':
    if sys.argv[1] == 'run':
        sys.exit(run(sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), Path(sys.argv[5])))
    if sys.argv[1] == 'verify':
        sys.exit(verify(Path(sys.argv[2])))
    sys.exit(__doc__)
