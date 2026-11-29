"""Start the stack, shoot the gallery and run the browser specs of a plan, and stop the stack.

Usage: python .github/ci/gallery.py <plan.json> <gallery-dir>
       python3 .github/ci/gallery.py --setup-failed <plan.json> <gallery-dir>

The plan comes from gallery_plan.py. The stack is the one every stage part starts (stack.py: the
nine services and the production web from web/.next, on the job's PostgreSQL). On it,
gallery.mjs shoots the plan's routes in headless Chrome, then browser_specs.mjs runs the plan's
browser specs with the web's own Playwright config, which reuses the app already listening.

The gallery folder gets the pictures and index.json, which lists every shot and, under specs,
every spec test and picture with its result. When the stack cannot start, index.json says so and
lists nothing else. Exits 0 only when the stack started and stopped cleanly, every shot passed
and every spec test passed.

With --setup-failed (the workflow's step after a failure) it writes an index that says the job
failed before the gallery wrote one, unless the gallery already did; that mode needs only the
Python standard library, so it works even when a setup step is what failed.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))

# Ample for the largest plan gallery_plan.py accepts; each shot also has its own deadline, and
# browser_specs.mjs stops Playwright after 30 minutes.
SHOTS_SECONDS = 30 * 60
SPECS_SECONDS = 32 * 60
ZERO = dict(shots=0, passed=0, failed=0, frames=0, seconds=0)


def base_index(plan, problems):
    """The index of a run with no shot: the plan, and why there is none if something failed."""
    return dict(schema_version=2, ok=not problems, problems=list(problems),
                commit=os.environ.get('GITHUB_SHA'), pull_request=os.environ.get('BT_PULL_REQUEST'),
                locales=plan.get('locales', []), themes=plan.get('themes', []), routes=plan.get('routes', []),
                summary=dict(ZERO), shots=[], specs=None)


def write(gallery, index):
    (gallery / 'index.json').write_text(json.dumps(index, indent=2) + '\n', encoding='utf-8')


def step(name, command, seconds, env, cwd):
    """Run one step on the stack; True when it exits 0."""
    print(f'::group::{name}', flush=True)
    started = time.monotonic()
    try:
        code = subprocess.run(command, cwd=cwd, env=env, timeout=seconds).returncode
    except subprocess.TimeoutExpired:
        print(f'::error title=Gallery::{name} did not finish within {seconds // 60} minutes', flush=True)
        code = None
    print('::endgroup::', flush=True)
    print(f"{'PASS' if code == 0 else 'FAIL'} {name} ({round(time.monotonic() - started)}s)", flush=True)
    return code == 0


def setup_failed(plan_path, gallery_path):
    gallery = Path(gallery_path)
    if (gallery / 'index.json').is_file():
        return 0
    try:
        plan = json.loads(Path(plan_path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        plan = {}
    gallery.mkdir(parents=True, exist_ok=True)
    write(gallery, base_index(plan, ['the job failed before the gallery wrote its index; '
                                     'the failed step in the job log says why']))
    return 0


def main(plan_path, gallery_path):
    from bt_ci import ROOT, SHARED, common_environment, work_dir
    from stage import browser_leftovers
    import stack

    plan = json.loads(Path(plan_path).read_text(encoding='utf-8'))
    gallery = Path(gallery_path)
    gallery.mkdir(parents=True, exist_ok=True)
    run = work_dir('run-gallery')
    temp = work_dir('tmp-gallery')
    try:
        stack.start(run)
    except Exception as error:
        print(f'::error title=Gallery::the stack did not start: {error}', flush=True)
        write(gallery, base_index(plan, [f'stack start: {str(error)[:300]}']))
        try:
            stack.stop(run)
        except BaseException as stop_error:
            print(f'stack stop: {stop_error}', flush=True)
        return 1
    env = dict(os.environ, **common_environment(), TMPDIR=str(temp),
               PYTHONPATH=':'.join(map(str, [run / 'contracts', *SHARED])))
    ok, problems = True, []
    if plan.get('routes'):
        if not step('screenshot gallery', ['node', '.github/ci/gallery.mjs', str(plan_path), str(gallery)],
                    SHOTS_SECONDS, env, ROOT):
            ok = False
            browser_leftovers(temp)
    specs = None
    if plan.get('specs'):
        result = work_dir('gallery-specs') / 'result.json'
        result.unlink(missing_ok=True)
        if not step('browser specs', ['node', '.github/ci/browser_specs.mjs', str(plan_path), str(gallery),
                                      str(result)], SPECS_SECONDS, env, ROOT):
            ok = False
            browser_leftovers(temp)
        try:
            specs = json.loads(result.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            specs = dict(ok=False, problems=['the specs ended before writing their result'], specs=plan['specs'],
                         tests=[], pictures=[])
    try:
        stack.stop(run)
    except BaseException as error:
        print(f'::error title=Gallery::stack stop: {error}', flush=True)
        problems.append(f'stack stop: {str(error)[:300]}')
        ok = False
    try:
        index = json.loads((gallery / 'index.json').read_text(encoding='utf-8')) if plan.get('routes') else None
    except (OSError, ValueError):
        index = None
    if index is None:
        index = base_index(plan, ['the shots ended before writing their index'] if plan.get('routes') else [])
    index['specs'] = specs
    index['problems'] = [*index.get('problems', []), *problems]
    index['ok'] = bool(index.get('ok')) and not problems and (specs is None or specs.get('ok') is True)
    write(gallery, index)
    return 0 if ok and index['ok'] else 1


if __name__ == '__main__':
    if sys.argv[1] == '--setup-failed':
        sys.exit(setup_failed(sys.argv[2], sys.argv[3]))
    sys.exit(main(sys.argv[1], sys.argv[2]))
