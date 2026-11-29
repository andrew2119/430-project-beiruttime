"""Read the screenshot route list from a pull request body and plan the gallery run.

Usage: python3 .github/ci/gallery_routes.py <plan.json>

The body comes from the BODY environment variable. The route list is the one fenced block whose
info string is screenshot-routes, for example:

    ```screenshot-routes
    /watches
    prices-filled /s3c-proof/prices?state=filled
    ```

Each line is a route path without its language prefix, optionally after a short name: lowercase
letters, digits and single hyphens. Without a name, one is made from the path. Blank lines and
lines starting with # are ignored.

The plan names every route, language and theme the run shoots. The languages come from
packages/i18n/src/index.ts and the themes from web/lib/theme.ts, so a new language or theme in
the app is shot without a change here.

On an edited pull request (ACTION=edited) the run is planned only when the route list itself
changed: OLD_BODY holds the body before the edit, and BODY_CHANGED is yes when the edit touched
the body at all. A title edit or a body edit that leaves the list as it was plans nothing.

Writes run=true|false and the plan to GITHUB_OUTPUT, the reason to the job summary, and exits
1 with the offending line named when the block cannot be read.
"""
import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
INFO = 'screenshot-routes'
MAX_ROUTES = 40
MAX_PATH = 300
NAME = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
NAME_LENGTH = 48
# RFC 3986 path and query characters, with percent escapes checked separately; no fragment.
PATH = re.compile(r"^/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*$")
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
    """The (first line number, lines) of each fenced block whose info string is the route list."""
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
        if index == len(lines) and info == INFO:
            raise BlockError(f'line {start}: the {INFO} block is never closed')
        if info == INFO:
            found.append((start + 1, lines[start:index]))
        index += 1
    return found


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


def routes(body, locales):
    """The routes of the body's route list, or None when it has none."""
    found = blocks(body or '')
    if not found:
        return None
    if len(found) > 1:
        raise BlockError(f'lines {found[0][0]} and {found[1][0]}: more than one {INFO} block')
    first, lines = found[0]
    planned, names, paths = [], set(), set()
    for number, raw in enumerate(lines, first):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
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
        raise BlockError(f'the block lists {len(planned)} routes; at most {MAX_ROUTES} fit one run')
    return planned or None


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


def main(plan_path):
    locales = literal_list('packages/i18n/src/index.ts', r'export const locales')
    themes = literal_list('web/lib/theme.ts', r'export const THEMES')
    try:
        planned = routes(os.environ.get('BODY', ''), locales)
    except BlockError as error:
        summary(f'The {INFO} block cannot be read: {error}.')
        print(f'::error title=Screenshot routes::{error}')
        output(run='false')
        return 1
    if planned is None:
        summary(f'No `{INFO}` block with a route in the pull request body, so there is nothing to shoot.')
        output(run='false')
        return 0
    if os.environ.get('ACTION') == 'edited':
        if os.environ.get('BODY_CHANGED') != 'yes':
            summary('The edit did not touch the body, so the gallery of the last push stands.')
            output(run='false')
            return 0
        try:
            before = routes(os.environ.get('OLD_BODY', ''), locales)
        except BlockError:
            before = None
        if before == planned:
            summary(f'The edit left the `{INFO}` block as it was, so the gallery of the last push stands.')
            output(run='false')
            return 0
    plan = dict(schema_version=1, routes=planned, locales=locales, themes=themes)
    Path(plan_path).write_text(json.dumps(plan, indent=2) + '\n', encoding='utf-8')
    shots = len(planned) * len(locales) * len(themes) * 2
    summary(f'{len(planned)} routes x {len(locales)} languages x {len(themes)} themes x 2 sizes = {shots} shots:')
    for route in planned:
        summary(f'- `{route["name"]}`: `{route["path"]}`')
    output(run='true', plan=json.dumps(plan, separators=(',', ':')))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
