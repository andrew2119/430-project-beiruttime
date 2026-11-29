// The browser every test script launches: BT_TEST_BROWSER, or else the newest Chrome for Testing that
// Playwright installed. Never a system browser. bundled_browser.py and bundled-browser.sh follow the same rule.
import {accessSync, constants, existsSync, readdirSync, realpathSync, rmSync, statSync} from 'node:fs';
import {mkdtemp} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const MISSING = 'No test browser found: run `pnpm --dir web exec playwright install chromium` to install Playwright\'s Chrome for Testing, or set BT_TEST_BROWSER to its executable.';
export const INVALID = 'BT_TEST_BROWSER must be the absolute path of a Chrome for Testing executable outside /Applications.';
const APP = 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const EXECUTABLES = [`chrome-mac-arm64/${APP}`, `chrome-mac-x64/${APP}`, `chrome-mac/${APP}`,
  'chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-win64/chrome.exe', 'chrome-win/chrome.exe'];

const runnable = path => {try {accessSync(path, constants.X_OK); return statSync(path).isFile();} catch {return false;}};

export function cacheRoot(env = process.env, platform = process.platform, home = homedir()) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'darwin') return join(home, 'Library/Caches/ms-playwright');
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData/Local'), 'ms-playwright');
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'ms-playwright');
}

/** The browser path, or the one sentence that says why there is none. */
export function findBrowser(env = process.env, platform = process.platform, home = homedir()) {
  const chosen = env.BT_TEST_BROWSER;
  if (chosen) {
    // The real path, so a link into /Applications is refused too; the disk may ignore case, so the match does.
    let real = '';
    try {real = isAbsolute(chosen) ? realpathSync(chosen) : '';} catch {}
    const system = [chosen, real].some(path => path.toLowerCase().includes('/applications/'));
    return real && !system && runnable(real) ? {path:real} : {error:INVALID};
  }
  const root = cacheRoot(env, platform, home);
  let names = [];
  try {names = readdirSync(root);} catch {}
  const revisions = names.filter(name => /^chromium-[0-9]+$/.test(name)).map(name => Number(name.slice(9))).sort((a, b) => b - a);
  for (const revision of revisions) {
    const folder = join(root, `chromium-${revision}`);
    if (!existsSync(join(folder, 'INSTALLATION_COMPLETE'))) continue;
    const path = EXECUTABLES.map(name => join(folder, name)).find(runnable);
    if (path) return {path};
  }
  return {error:MISSING};
}

/** The browser path; stops the script with the reason when there is none. */
export function browserPath() {
  const {path, error} = findBrowser();
  if (error) {console.error(error); process.exit(1);}
  return path;
}

/** A new, empty profile folder for one run. */
export const freshProfile = () => mkdtemp(join(tmpdir(), 'bt-browser-'));

/** On Ctrl-C or a stop request, ends the browser and removes the run's own profile before exiting. */
export function stopOnInterrupt(child, profile) {
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => {
    child.kill('SIGKILL');
    rmSync(profile, {recursive:true, force:true, maxRetries:10, retryDelay:100});
    process.exit(code);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(browserPath());
