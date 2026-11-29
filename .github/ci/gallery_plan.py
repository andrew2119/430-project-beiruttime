"""Read the screenshot routes and browser specs from a pull request body and plan the run.

Usage: python3 .github/ci/gallery_plan.py <plan.json>

The body comes from the BODY environment variable. It may hold two fenced blocks, each at most
once. The route list has the info string screenshot-routes:

    ```screenshot-routes
    /watches
    prices-filled /s3c-proof/prices?state=filled
    ```

Each line is a route path without its language prefix, optionally after a short name: lowercase
letters, digits and single hyphens. Without a name, one is made from the path.

The spec list has the info string browser-specs:

    ```browser-specs
    web/tests/browser/a11y/axe.spec.ts
    ```

Each line is one Playwright file under web/tests/browser/, ending in .spec.ts or .visual.ts, that
exists in the tested commit; the commit must also carry web/playwright.config.ts with the
desktop-chromium and phone-chromium projects. In both blocks, blank lines and lines starting
with # are ignored.

The plan names every route, spec, language and theme the run covers. The languages come from
packages/i18n/src/index.ts and the themes from web/lib/theme.ts, so a new language or theme in
the app is shot without a change here.

On an edited pull request (ACTION=edited) the run is planned only when a list itself changed:
OLD_BODY holds the body before the edit, and BODY_CHANGED is yes when the edit touched the body
at all. A title edit or a body edit that leaves both lists as they were plans nothing.

Writes run, routes and specs (true or false) and the plan to GITHUB_OUTPUT, the reason to the
job summary, and exits 1 with the offending line named when a block cannot be read.
"""
import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
ROUTES = 'screenshot-routes'
SPECS = 'browser-specs'
MAX_ROUTES = 40
MAX_SPECS = 40
MAX_PATH = 300
# The web Playwright projects the specs run in; browser_specs.mjs names the same two.
PROJECTS = ('desktop-chromium', 'phone-chromium')
NAME = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
NAME_LENGTH = 48
# RFC 3986 path and query characters, with percent escapes checked separately; no fragment.
PATH = re.compile(r"^/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$")
# Every segment starts with a letter, digit, _ or -, so none is . or .. or hidden.
SPEC = re.compile(r'^web/tests/browser/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:spec|visual)\.ts$')
OPEN = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')


class BlockError(ValueError):
    pass


def literal_list(path, pattern):
    """The quoted strings of the first array literal the pattern finds in a source file."""
    source = (ROOT / path).read_text(encoding='utf-8')
    match = re.search(pattern + r'\s*=\s*\[([^\]]*)\]', source)
    if not match:
        raise SystemExit(f'::error::Could not find {pattern} in {path}')
    values = re.findall(r"""['"]([a-z][a-z0-9-]*)['"]""", match.group(1))
    if not values or len(set(values)) != len(values):
        raise SystemExit(f'::error::{pattern} in {path} is empty or repeats a value')
    return values


def blocks(body):
    """The (info string, first line number, lines) of each fenced block of the body."""
    lines = body.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    found, index = [], 0
    while index < len(lines):
        match = OPEN.match(lines[index])
        if not match:
            index += 1
            continue
        fence, rest = match.group(1), match.group(2).strip()
        if fence[0] == '`' and '`' in rest:
            index += 1
            continue
        info = rest.split()[0] if rest else ''
        closing = re.compile(r'^ {0,3}' + re.escape(fence[0]) + '{' + str(len(fence)) + r',}[ \t]*$')
        start, index = index + 1, index + 1
        while index < len(lines) and not closing.match(lines[index]):
            index += 1
        if index == len(lines) and info in (ROUTES, SPECS):
            raise BlockError(f'line {start}: the {info} block is never closed')
        found.append((info, start + 1, lines[start:index]))
        index += 1
    return found


def block_lines(found, info):
    """The (line number, text) of each line of the body's one block with that info string."""
    mine = [(first, lines) for name, first, lines in found if name == info]
    if not mine:
        return None
    if len(mine) > 1:
        raise BlockError(f'lines {mine[0][0]} and {mine[1][0]}: more than one {info} block')
    first, lines = mine[0]
    return [(number, raw.strip()) for number, raw in enumerate(lines, first)
            if raw.strip() and not raw.strip().startswith('#')]


def derived_name(path):
    name = re.sub(r'[^a-z0-9]+', '-', path.lower()).strip('-')[:NAME_LENGTH].strip('-')
    return name or 'home'


def check_path(path, locales, where):
    if len(path) > MAX_PATH:
        raise BlockError(f'{where}: the path is longer than {MAX_PATH} characters')
    if not PATH.match(path) or path.startswith('//'):
        raise BlockError(f'{where}: {path!r} is not a site path (it must start with one / and hold no # or space)')
    if re.search(r'%(?![0-9A-Fa-f]{2})', path):
        raise BlockError(f'{where}: {path!r} has a broken percent escape')
    segments = path.split('?', 1)[0].split('/')
    if any(segment in ('.', '..') for segment in segments):
        raise BlockError(f'{where}: {path!r} has a . or .. segment')
    if len(segments) > 1 and segments[1] in locales:
        raise BlockError(f'{where}: {path!r} starts with a language; write it without one, every language is shot')


def routes(found, locales):
    """The routes of the body's route list, or None when it has none."""
    lines = block_lines(found, ROUTES)
    planned, names, paths = [], set(), set()
    for number, line in lines or ():
        where = f'line {number}'
        parts = line.split()
        if len(parts) > 2:
            raise BlockError(f'{where}: write a path, or a name and a path, not {len(parts)} words')
        name, path = (parts if len(parts) == 2 else (None, parts[0]))
        check_path(path, locales, where)
        if name is not None and (not NAME.match(name) or len(name) > NAME_LENGTH):
            raise BlockError(f'{where}: {name!r} is not a name (lowercase letters, digits and single hyphens, '
                             f'at most {NAME_LENGTH})')
        if path in paths:
            raise BlockError(f'{where}: {path} is listed twice')
        name = name or derived_name(path)
        if name in names:
            raise BlockError(f'{where}: the name {name!r} is used twice; give one of the routes its own name')
        names.add(name)
        paths.add(path)
        planned.append(dict(name=name, path=path))
    if len(planned) > MAX_ROUTES:
        raise BlockError(f'the {ROUTES} block lists {len(planned)} routes; at most {MAX_ROUTES} fit one run')
    return planned or None


def check_suite(where):
    """The tested commit must carry the web's Playwright suite with both sizes the specs run at."""
    config, package = ROOT / 'web/playwright.config.ts', ROOT / 'web/package.json'
    try:
        has_suite = (not config.is_symlink() and config.is_file() and package.is_file()
                     and all(f"'{project}'" in config.read_text(encoding='utf-8') for project in PROJECTS)
                     and '"@playwright/test"' in package.read_text(encoding='utf-8'))
    except (OSError, UnicodeDecodeError):
        has_suite = False
    if not has_suite:
        raise BlockError(f'{where}: the tested commit has no web Playwright suite (web/playwright.config.ts with '
                         f'the {" and ".join(PROJECTS)} projects, and @playwright/test in web/package.json)')


def specs(found, check_files):
    """The spec files of the body's spec list, or None when it has none."""
    lines = block_lines(found, SPECS)
    if lines and check_files:
        check_suite(f'line {lines[0][0]}')
    planned = []
    for number, line in lines or ():
        where = f'line {number}'
        if len(line.split()) != 1:
            raise BlockError(f'{where}: write one spec file per line')
        if len(line) > MAX_PATH or not SPEC.match(line):
            raise BlockError(f'{where}: {line!r} is not a spec file (a path under web/tests/browser/ ending in '
                             f'.spec.ts or .visual.ts)')
        if line in planned:
            raise BlockError(f'{where}: {line} is listed twice')
        if check_files:
            target = ROOT / line
            if target.is_symlink() or not target.is_file():
                raise BlockError(f'{where}: {line} is not a file in the tested commit')
        planned.append(line)
    if len(planned) > MAX_SPECS:
        raise BlockError(f'the {SPECS} block lists {len(planned)} specs; at most {MAX_SPECS} fit one run')
    return planned or None


def read(body, locales, check_files):
    found = blocks(body or '')
    return routes(found, locales), specs(found, check_files)


def output(**values):
    target = os.environ.get('GITHUB_OUTPUT')
    for key, value in values.items():
        print(f'{key}={value}')
        if target:
            with open(target, 'a', encoding='utf-8') as stream:
                stream.write(f'{key}={value}\n')


def summary(text):
    print(text)
    target = os.environ.get('GITHUB_STEP_SUMMARY')
    if target:
        with open(target, 'a', encoding='utf-8') as stream:
            stream.write(text + '\n')


def nothing(reason):
    summary(reason)
    output(run='false', routes='false', specs='false')
    return 0


def main(plan_path):
    locales = literal_list('packages/i18n/src/index.ts', r'export const locales')
    themes = literal_list('web/lib/theme.ts', r'export const THEMES')
    try:
        planned_routes, planned_specs = read(os.environ.get('BODY', ''), locales, check_files=True)
    except BlockError as error:
        summary(f'The pull request body cannot be read: {error}.')
        print(f'::error title=Gallery plan::{error}')
        output(run='false', routes='false', specs='false')
        return 1
    if planned_routes is None and planned_specs is None:
        return nothing(f'No `{ROUTES}` or `{SPECS}` block with an entry in the pull request body, so nothing runs.')
    if os.environ.get('ACTION') == 'edited':
        if os.environ.get('BODY_CHANGED') != 'yes':
            return nothing('The edit did not touch the body, so the run of the last push stands.')
        try:
            before = read(os.environ.get('OLD_BODY', ''), locales, check_files=False)
        except BlockError:
            before = None
        if before == (planned_routes, planned_specs):
            return nothing(f'The edit left the `{ROUTES}` and `{SPECS}` blocks as they were, '
                           'so the run of the last push stands.')
    plan = dict(schema_version=2, routes=planned_routes or [], specs=planned_specs or [], locales=locales,
                themes=themes)
    Path(plan_path).write_text(json.dumps(plan, indent=2) + '\n', encoding='utf-8')
    if planned_routes:
        shots = len(planned_routes) * len(locales) * len(themes) * 2
        summary(f'{len(planned_routes)} routes x {len(locales)} languages x {len(themes)} themes x 2 sizes = '
                f'{shots} shots:')
        for route in planned_routes:
            summary(f'- `{route["name"]}`: `{route["path"]}`')
    if planned_specs:
        summary(f'{len(planned_specs)} browser specs at desktop and phone size:')
        for spec in planned_specs:
            summary(f'- `{spec}`')
    output(run='true', routes='true' if planned_routes else 'false', specs='true' if planned_specs else 'false',
           plan=json.dumps(plan, separators=(',', ':')))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
