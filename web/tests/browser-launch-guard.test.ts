import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Test scripts must never start the browser a person uses every day: each one takes the
// Chrome for Testing that Playwright installs, through one small resolver per language.
const root = fileURLToPath(new URL('../../', import.meta.url));
const git = (...args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000 });
const systemChrome = ['', 'Applications', 'Google Chrome.app'].join('/');
const launches = /--(headless|remote-debugging-(port|pipe))\b/;
const flags = ['--use-mock-keychain', '--password-store=basic'];
const resolvers = {
  node: ['node', 'tests/browser/bundled-browser.mjs'],
  python: ['python3', '-I', 'tests/browser/bundled_browser.py'],
  shell: ['bash', 'tests/browser/bundled-browser.sh'],
};

describe('Test scripts launch only the bundled test browser', () => {
  it('no tracked file outside .github names the system Chrome app', () => {
    const found = git('grep', '-l', '-I', '-i', '-F', systemChrome, '--', '.', ':!.github');
    expect(found.error).toBeUndefined();
    expect(found.status === 0 ? found.stdout.trim().split('\n') : []).toEqual([]);
    expect(found.status).toBe(1);
  });

  it('every script that starts a Chromium passes both keychain flags', () => {
    const listed = git('ls-files', '-z', '--', '*.mjs', '*.cjs', '*.js', '*.ts', '*.py', '*.sh');
    expect(listed.status).toBe(0);
    const scripts = listed.stdout.split('\0').filter(Boolean)
      .filter(path => launches.test(readFileSync(join(root, path), 'utf8')));
    expect(scripts.length).toBeGreaterThan(0);
    const missing = scripts.filter(path => {
      const source = readFileSync(join(root, path), 'utf8');
      return !flags.every(flag => source.includes(flag));
    });
    expect(missing).toEqual([]);
  });

  describe('the node, python and shell resolvers agree', () => {
    const work = mkdtempSync(join(tmpdir(), 'bt-resolver-'));
    const browser = (path: string, executable = true) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '#!/bin/sh\n');
      chmodSync(path, executable ? 0o755 : 0o644);
      return path;
    };
    const install = (cache: string, revision: string, complete = true) => {
      const path = browser(join(cache, revision, 'chrome-linux64/chrome'));
      if (complete) writeFileSync(join(cache, revision, 'INSTALLATION_COMPLETE'), '');
      return path;
    };
    const cache = join(work, 'cache');
    const newest = install(cache, 'chromium-1150');
    install(cache, 'chromium-1100');
    install(cache, 'chromium-1200', false);
    install(cache, 'chromium_headless_shell-1300');
    install(cache, 'chromium-next');
    const home = join(work, 'home');
    const mac = install(join(home, 'Library/Caches/ms-playwright'), 'chromium-1001');
    const linux = install(join(home, '.cache/ms-playwright'), 'chromium-1002');
    const chosen = browser(join(work, 'chosen/chrome'));
    const plain = browser(join(work, 'plain/chrome'), false);
    // The disk may ignore case, and a link may point into the folder, so both must be refused.
    const lowerCase = browser(join(work, 'lower/applications/chrome'));
    const link = (path: string, target: string) => {
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(target, path);
      return path;
    };
    const intoSystem = link(join(work, 'link/chrome'), browser(join(work, 'upper/Applications/chrome')));
    const toChosen = link(join(work, 'alias/chrome'), chosen);
    mkdirSync(join(work, 'empty'));
    afterAll(() => rmSync(work, { recursive: true, force: true }));
    const base = { NODE_ENV: 'test' as const, PATH: process.env.PATH ?? '', HOME: home };
    const missing = /^No test browser found: run `pnpm --dir web exec playwright install chromium` .*BT_TEST_BROWSER/;
    const invalid = /^BT_TEST_BROWSER must be the absolute path of a Chrome for Testing executable outside \/Applications\.$/;
    const cases: [string, Record<string, string>, string | RegExp][] = [
      ['the newest complete install under PLAYWRIGHT_BROWSERS_PATH', { PLAYWRIGHT_BROWSERS_PATH: cache }, newest],
      ['BT_TEST_BROWSER before any install', { PLAYWRIGHT_BROWSERS_PATH: cache, BT_TEST_BROWSER: chosen }, realpathSync(chosen)],
      ['the real path for a link to a test browser', { BT_TEST_BROWSER: toChosen }, realpathSync(chosen)],
      ['the standard Playwright cache by default', {}, process.platform === 'darwin' ? mac : linux],
      ['a refusal for a browser under /Applications', { BT_TEST_BROWSER: `${systemChrome}/Contents/MacOS/Google Chrome` }, invalid],
      ['a refusal for a browser under /applications in any case', { BT_TEST_BROWSER: lowerCase }, invalid],
      ['a refusal for a link to a browser under /Applications', { BT_TEST_BROWSER: intoSystem }, invalid],
      ['a refusal for a file that cannot run', { BT_TEST_BROWSER: plain }, invalid],
      ['a refusal for a relative path', { BT_TEST_BROWSER: 'chrome' }, invalid],
      ['one sentence when nothing is installed', { PLAYWRIGHT_BROWSERS_PATH: join(work, 'empty') }, missing],
    ];

    it.each(cases)('%s', (_name, env, expected) => {
      const results = Object.values(resolvers).map(([command, ...args]) => {
        const run = spawnSync(command, args, { cwd: root, env: { ...base, ...env }, encoding: 'utf8', timeout: 10_000 });
        return { status: run.status, stdout: run.stdout.trim(), stderr: run.stderr.trim() };
      });
      for (const result of results) {
        if (typeof expected === 'string') expect(result).toEqual({ status: 0, stdout: expected, stderr: '' });
        else {
          expect(result).toMatchObject({ status: 1, stdout: '' });
          expect(result.stderr).toMatch(expected);
        }
      }
      expect(new Set(results.map(result => JSON.stringify(result))).size).toBe(1);
    });
  });
});
