"""Start the stack, shoot the screenshot gallery of a plan, and stop the stack.

Usage: python .github/ci/gallery.py <plan.json> <gallery-dir>

The plan comes from gallery_routes.py. The stack is the one every stage part starts
(stack.py: the nine services and the production web from web/.next, on the job's PostgreSQL),
and gallery.mjs drives headless Chrome against it. The gallery folder gets one picture per
frame and index.json, which lists every shot and its result; when the stack cannot start,
index.json says so and lists no shot.
Exits 0 only when the stack started and stopped cleanly and every shot passed.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bt_ci import ROOT, SHARED, common_environment, work_dir  # noqa: E402
from stage import browser_leftovers  # noqa: E402
import stack  # noqa: E402

# Ample for the largest plan gallery_routes.py accepts; each shot also has its own deadline.
SECONDS = 35 * 60


def stack_failure(gallery, plan, problem):
    """The index of a run whose stack never came up: the plan, no shot, and why."""
    index = dict(schema_version=1, ok=False, problems=[problem], plan=plan, shots=[],
                 summary=dict(shots=0, passed=0, failed=0))
    (gallery / 'index.json').write_text(json.dumps(index, indent=2) + '\n', encoding='utf-8')


def main(plan_path, gallery_path):
    plan = json.loads(Path(plan_path).read_text(encoding='utf-8'))
    gallery = Path(gallery_path)
    gallery.mkdir(parents=True, exist_ok=True)
    run = work_dir('run-gallery')
    temp = work_dir('tmp-gallery')
    try:
        stack.start(run)
    except Exception as error:
        print(f'::error title=Screenshot gallery::the stack did not start: {error}', flush=True)
        stack_failure(gallery, plan, f'stack start: {str(error)[:300]}')
        try:
            stack.stop(run)
        except BaseException as stop_error:
            print(f'stack stop: {stop_error}', flush=True)
        return 1
    env = dict(os.environ, **common_environment(), TMPDIR=str(temp),
               PYTHONPATH=':'.join(map(str, [run / 'contracts', *SHARED])))
    started = time.monotonic()
    try:
        code = subprocess.run(['node', '.github/ci/gallery.mjs', str(plan_path), str(gallery)], cwd=ROOT, env=env,
                              timeout=SECONDS).returncode
    except subprocess.TimeoutExpired:
        print(f'::error title=Screenshot gallery::the shots did not finish within {SECONDS // 60} minutes', flush=True)
        code = 1
    print(f'Shots took {round(time.monotonic() - started)}s.', flush=True)
    if code != 0:
        browser_leftovers(temp)
    try:
        stack.stop(run)
    except BaseException as error:
        print(f'::error title=Screenshot gallery::stack stop: {error}', flush=True)
        code = code or 1
    if not (gallery / 'index.json').is_file():
        stack_failure(gallery, plan, 'the shots ended before writing their index')
        code = code or 1
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1], sys.argv[2]))
