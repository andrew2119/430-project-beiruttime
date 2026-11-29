import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ENGINE_BROWSERS, engineFloor, rulebookFloors, versionAtLeast } from '../tests/browser/helpers/browser-floors.ts';

/**
 * The browser projects the suite runs, pinned against web/playwright.config.ts.
 *
 * Desktop Chromium runs every spec. Each other project names the specs it runs,
 * so a new spec joins it on purpose, and each named spec must exist. A spec
 * whose checks only mean something on one kind of project must be named by
 * that project: a phone measurement on both phone engines, a WebKit branch on a
 * WebKit project, the capabilities record on every project. A spec that skips
 * every engine but Chromium is never named on a WebKit project, where it would
 * only skip. The browser floors in docs/frontend-rules.md and the browser list
 * in web/package.json name the same browsers, and every engine the suite runs
 * has a floor.
 */
const WEB = fileURLToPath(new URL('../', import.meta.url));
const ROOT = join(WEB, '..');
const SPECS_DIR = join(WEB, 'tests/browser');
const { default: config } = await import(pathToFileURL(join(WEB, 'playwright.config.ts')).href);

/** Playwright's own glob matcher, so a listed pattern is read exactly the way the runner reads it. */
const playwrightTest = createRequire(join(WEB, 'package.json')).resolve('@playwright/test/package.json');
const playwright = createRequire(playwrightTest).resolve('playwright/package.json');
const { createFileMatcher } = createRequire(playwright)('playwright/lib/util');

/** The shell's breakpoint (web/tests/browser/visual/at-rest.ts): at or under this width the phone frame is drawn. */
const PHONE_WIDTH = 850;

const PROJECTS = [
  { name: 'desktop-chromium', browserName: 'chromium', phone: false },
  { name: 'phone-chromium', browserName: 'chromium', phone: true },
  { name: 'phone-webkit', browserName: 'webkit', phone: true },
  { name: 'reduced-motion', browserName: 'chromium', phone: false, reducedMotion: 'reduce' },
  { name: 'desktop-webkit', browserName: 'webkit', phone: false },
];

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

/** Every file under tests/browser, as a path from tests/browser with forward slashes. */
const FILES = walk(SPECS_DIR).map((path) => relative(SPECS_DIR, path).split(sep).join('/')).sort();
const suiteMatch = createFileMatcher(config.testMatch);
const SPECS = FILES.filter((file) => suiteMatch(join(SPECS_DIR, file)));
const source = (spec) => readFileSync(join(SPECS_DIR, spec), 'utf8');
const project = (name) => config.projects.find((entry) => entry.name === name);

/** The specs a project runs: its own named list, or the suite's pattern when it names none. */
function specsOf(entry) {
  if (entry.testMatch === undefined) return SPECS;
  const match = createFileMatcher(entry.testMatch);
  return SPECS.filter((spec) => match(join(SPECS_DIR, spec)));
}

/** What a spec's own source says about where it can run. */
const SPEC_NEEDS = {
  phone: (text) => /test\.skip\([^;]*>\s*PHONE_WIDTH/.test(text),
  chromiumOnly: (text) => /browserName\s*!==\s*'chromium'/.test(text),
  webkitBranch: (text) => /browserName\s*===\s*'webkit'/.test(text),
  everyProject: (text) => text.includes("'browser-capabilities.json'"),
  reducedMotion: (text) => /reducedMotion|prefers-reduced-motion/.test(text),
};

test('the suite runs five projects in order, on Chromium and WebKit only', () => {
  assert.deepEqual(
    config.projects.map((entry) => ({ name: entry.name, browserName: entry.use?.browserName })),
    PROJECTS.map(({ name, browserName }) => ({ name, browserName })),
  );
  assert.doesNotMatch(readFileSync(join(WEB, 'playwright.config.ts'), 'utf8'), /firefox/i);
});

test('each project draws the screen its name promises', () => {
  for (const expected of PROJECTS) {
    const use = project(expected.name).use ?? {};
    const width = use.viewport?.width ?? 0;
    assert.equal(width > 0 && width <= PHONE_WIDTH, expected.phone, `${expected.name} viewport width ${width}`);
    assert.equal(!!use.isMobile && !!use.hasTouch, expected.phone, `${expected.name} touch and mobile`);
    assert.equal(use.contextOptions?.reducedMotion, expected.reducedMotion, `${expected.name} reduced motion`);
  }
});

test('desktop Chromium runs every spec, and each other project names its own existing specs once', () => {
  assert.ok(SPECS.length > 0, 'the suite pattern finds the specs');
  assert.ok(SPECS.every((spec) => /\.(spec|visual)\.ts$/.test(spec)), 'only specs and visual checks match the suite pattern');
  assert.equal(project('desktop-chromium').testMatch, undefined, 'desktop Chromium keeps the suite pattern');
  for (const { name } of PROJECTS.slice(1)) {
    const patterns = project(name).testMatch;
    assert.ok(Array.isArray(patterns) && patterns.length > 0, `${name} names its specs`);
    assert.equal(new Set(patterns).size, patterns.length, `${name} names each spec once`);
    for (const pattern of patterns) {
      assert.equal(typeof pattern, 'string', `${name} names specs by path`);
      const claimed = SPECS.filter((spec) => createFileMatcher(pattern)(join(SPECS_DIR, spec)));
      assert.deepEqual(claimed.length, 1, `${name} pattern ${pattern} names exactly one existing spec (${claimed.join(', ') || 'none'})`);
    }
  }
});

test('every spec runs where its own checks mean something', () => {
  const runs = Object.fromEntries(PROJECTS.map(({ name }) => [name, specsOf(project(name))]));
  const on = (spec) => PROJECTS.filter(({ name }) => runs[name].includes(spec));
  for (const spec of SPECS) {
    const text = source(spec), where = on(spec);
    assert.ok(where.length > 0, `${spec} runs in at least one project`);
    if (SPEC_NEEDS.phone(text)) for (const phone of PROJECTS.filter((entry) => entry.phone)) assert.ok(where.includes(phone), `${spec} measures a phone, so ${phone.name} runs it`);
    if (SPEC_NEEDS.chromiumOnly(text)) assert.ok(where.every((entry) => entry.browserName === 'chromium'), `${spec} skips outside Chromium, so no WebKit project names it`);
    if (SPEC_NEEDS.webkitBranch(text)) assert.ok(where.some((entry) => entry.browserName === 'webkit'), `${spec} has a WebKit branch, so a WebKit project runs it`);
    if (SPEC_NEEDS.everyProject(text)) assert.deepEqual(where.map(({ name }) => name), PROJECTS.map(({ name }) => name), `${spec} records each run's browser, so every project runs it`);
    if (SPEC_NEEDS.reducedMotion(text)) assert.ok(where.some(({ name }) => name === 'reduced-motion'), `${spec} reads reduced motion, so the reduced-motion project runs it`);
  }
});

test('the source rules that place a spec still find what they look for', () => {
  const found = Object.fromEntries(Object.entries(SPEC_NEEDS).map(([need, read]) => [need, SPECS.filter((spec) => read(source(spec)))]));
  assert.ok(found.phone.includes('a11y/axe.spec.ts'), 'the touch target check is read as a phone measurement');
  assert.ok(found.everyProject.includes('a11y/axe.spec.ts'), 'the capabilities record is found');
  assert.ok(found.chromiumOnly.includes('perf/page-weight.spec.ts'), 'the page weight check is read as Chromium only');
  assert.ok(found.webkitBranch.includes('shell/route-focus.spec.ts'), 'the skip link WebKit key is found');
  assert.ok(found.reducedMotion.includes('shell/nav-icons.spec.ts'), 'the reduced motion checks are found');
});

test('the rulebook floors and the browser list name the same browsers, and every engine the suite runs has a floor', () => {
  const floors = rulebookFloors(readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8'));
  const { browserslist } = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8'));
  assert.ok(floors.length > 0, 'the rulebook states its browser floors');
  assert.deepEqual(browserslist, floors.map(({ entry }) => entry), 'web/package.json lists exactly the rulebook floors, in order');
  for (const { browser, floor, entry } of floors) assert.equal(entry, `${browser} >= ${floor}`, `${browser} row agrees with its own entry`);
  for (const [engine, browsers] of Object.entries(ENGINE_BROWSERS)) {
    const named = PROJECTS.filter(({ browserName }) => browserName === engine).map(({ name }) => name);
    for (const browser of browsers) {
      const row = floors.find((entry) => entry.browser === browser);
      assert.ok(row, `${browser} has a floor`);
      assert.deepEqual(row.runs, named, `${browser} floor names the projects that run its engine`);
    }
  }
  for (const row of floors.filter(({ browser }) => !Object.values(ENGINE_BROWSERS).flat().includes(browser))) assert.deepEqual(row.runs, [], `${row.browser} is not run by the suite`);
});

test('the floors table reader rejects a drifted table', () => {
  const law = readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8');
  const floors = rulebookFloors(law);
  assert.notDeepEqual(rulebookFloors(law.replace('| Safari | 16.4 |', '| Safari | 16.3 |')), floors);
  assert.deepEqual(rulebookFloors(law.replace('### Browser floors', '### Floors')), []);
});

test('the capabilities record holds each engine to the lowest floor of the browsers it stands for', () => {
  const floors = rulebookFloors(readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8'));
  assert.equal(engineFloor(floors, 'chromium'), '119');
  assert.equal(engineFloor(floors, 'webkit'), '16.4');
  assert.equal(engineFloor(floors, 'firefox'), null, 'an engine the suite does not run has no floor here');
  assert.equal(engineFloor(rulebookFloors(readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8').replace('| iOS | 16.4 | `iOS >= 16.4`', '| iOS | 15.6 | `iOS >= 15.6`')), 'webkit'), '15.6', 'the lower of an engine\'s browsers is its floor');
  for (const [version, floor] of [['119', '119'], ['119.0.6045.9', '119'], ['131.0.6778.33', '119'], ['16.4', '16.4'], ['16.4.1', '16.4'], ['17.0', '16.4'], ['26.0', '16.4']]) assert.ok(versionAtLeast(version, floor), `${version} meets ${floor}`);
  for (const [version, floor] of [['118.0.5993.70', '119'], ['16.3', '16.4'], ['16.3.9', '16.4'], ['15.6', '16.4']]) assert.ok(!versionAtLeast(version, floor), `${version} is below ${floor}`);
  const record = source('a11y/axe.spec.ts');
  assert.match(record, /engineFloor\(/, 'the capabilities record reads its engine floor');
  assert.match(record, /versionAtLeast\(browser\.version\(\)/, 'the capabilities record holds the running engine to it');
});
