"""The browser every test script launches: BT_TEST_BROWSER, or else the newest Chrome for Testing that
Playwright installed. Never a system browser. bundled-browser.mjs and bundled-browser.sh follow the same rule.
"""
import os
from pathlib import Path
import re
import signal
import sys

MISSING = ('No test browser found: run `pnpm --dir web exec playwright install chromium` to install Playwright\'s '
           'Chrome for Testing, or set BT_TEST_BROWSER to its executable.')
INVALID = 'BT_TEST_BROWSER must be the absolute path of a Chrome for Testing executable outside /Applications.'
APP = 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
EXECUTABLES = (f'chrome-mac-arm64/{APP}', f'chrome-mac-x64/{APP}', f'chrome-mac/{APP}',
               'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe')


def runnable(path):
    return os.path.isfile(path) and os.access(path, os.X_OK)


def cache_root(environ, platform=sys.platform, home=None):
    home = home or os.path.expanduser('~')
    if environ.get('PLAYWRIGHT_BROWSERS_PATH'):
        return environ['PLAYWRIGHT_BROWSERS_PATH']
    if platform == 'darwin':
        return os.path.join(home, 'Library/Caches/ms-playwright')
    if platform == 'win32':
        return os.path.join(environ.get('LOCALAPPDATA') or os.path.join(home, 'AppData/Local'), 'ms-playwright')
    return os.path.join(environ.get('XDG_CACHE_HOME') or os.path.join(home, '.cache'), 'ms-playwright')


def find_browser(environ=None):
    """The browser path, or None and the one sentence that says why there is none."""
    environ = os.environ if environ is None else environ
    chosen = environ.get('BT_TEST_BROWSER')
    if chosen:
        # The real path, so a link into /Applications is refused too; the disk may ignore case, so the match does.
        real = os.path.realpath(chosen) if os.path.isabs(chosen) else ''
        system = any('/applications/' in path.lower() for path in (chosen, real))
        good = real and not system and runnable(real)
        return (real, None) if good else (None, INVALID)
    root = Path(cache_root(environ))
    try:
        names = os.listdir(root)
    except OSError:
        names = []
    for revision in sorted((int(name[9:]) for name in names if re.fullmatch(r'chromium-[0-9]+', name)), reverse=True):
        folder = root / f'chromium-{revision}'
        if not (folder / 'INSTALLATION_COMPLETE').exists():
            continue
        for name in EXECUTABLES:
            if runnable(folder / name):
                return str(folder / name), None
    return None, MISSING


def browser_path():
    """The browser path; stops the script with the reason when there is none."""
    path, error = find_browser()
    if error:
        raise SystemExit(error)
    return path


def stop_on_terminate():
    """Turns a stop request into a normal exit, so the script's own clean-up still runs."""
    signal.signal(signal.SIGTERM, lambda number, frame: sys.exit(128 + number))


if __name__ == '__main__':
    print(browser_path())
