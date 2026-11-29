import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACCEPTANCE, FRAME_LIKE, METHODS, NOT_FRAMES, NO_ROW, ROWS, WAIT_CLASSES, WAIT_SELECTOR } from './press-rows.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKIP = new Set(['node_modules', '.next', 'test-results', 'dist']);

function files(dir, test) {
  if (!existsSync(dir)) return [];
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const at = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...files(at, test));
    else if (test(entry.name)) found.push(at);
  }
  return found;
}

const routeOf = file => '/' + relative(join(ROOT, 'web/app'), file).replace(/(^|\/)page\.tsx$/, '').split('/').filter(part => part && !part.startsWith('(')).join('/');
const ROUTES = [...new Set(files(join(ROOT, 'web/app'), name => name === 'page.tsx').map(routeOf))].sort();

test('every page of the app has a row or a stated reason, never both', () => {
  const rowed = new Set(ROWS.map(row => row.route));
  for (const route of ROUTES) {
    const reason = NO_ROW[route];
    assert.ok(rowed.has(route) || (typeof reason === 'string' && reason.length > 20), `${route} has no row and no reason`);
    assert.ok(!(rowed.has(route) && reason), `${route} has a row and a reason`);
  }
});

test('rows and reasons name only routes the app draws', () => {
  for (const route of [...ROWS.map(row => row.route), ...Object.keys(NO_ROW), ...ACCEPTANCE]) assert.ok(ROUTES.includes(route), `${route} is not a page of the app`);
});

test('every route 4d holds to the table has a row', () => {
  for (const route of ACCEPTANCE) assert.ok(ROWS.some(row => row.route === route), route);
});

test('rows are complete, unique and walkable', () => {
  const ids = new Set();
  const proofs = new Set();
  for (const row of ROWS) {
    assert.match(row.id, /^[a-z][a-z-]*$/, row.id);
    assert.ok(!ids.has(row.id), `${row.id} twice`);
    ids.add(row.id);
    for (const field of ['area', 'name', 'route', 'path']) assert.ok(typeof row[field] === 'string' && row[field], `${row.id} has no ${field}`);
    assert.ok(row.path === '{listing}' || row.path.startsWith('/en/'), `${row.id} path is not an English address`);
    const proof = row.content?.css ?? row.content?.text;
    assert.ok(typeof proof === 'string' && proof, `${row.id} has no content proof`);
    if (row.content.css) assert.ok(row.content.css.startsWith('.bt-page:not(.bt-page-wait) '), `${row.id} proof could match a loading frame`);
    assert.ok(!proofs.has(`${row.path} ${proof}`), `${row.id} proves the same as another row`);
    proofs.add(`${row.path} ${proof}`);
    if (row.open === 'address') {
      assert.equal(row.from, undefined, `${row.id} is opened by its address and has no from page`);
      assert.equal(row.press, undefined, `${row.id} is opened by its address and has no press`);
    } else {
      assert.equal(row.open, undefined, `${row.id} open must be "address" or absent`);
      assert.ok(typeof row.from === 'string' && row.from.startsWith('/en/'), `${row.id} has no from page`);
      assert.notEqual(row.from, row.path, `${row.id} is pressed from itself`);
    }
    if (row.fixed !== undefined) assert.ok(typeof row.fixed === 'string' && row.fixed.length > 20, `${row.id} fixed needs a reason`);
  }
});

test('every column is explained and named once', () => {
  assert.deepEqual(METHODS.map(method => method.id), ['code', 'intent', 'kept', 'refresh', 'frame', 'steady']);
  assert.equal(new Set(METHODS.map(method => method.label)).size, METHODS.length);
  for (const method of METHODS) assert.ok(method.means.length > 60, method.id);
});

test('every class of the stylesheets that reads like a loading frame is classified', () => {
  const sheets = [...files(join(ROOT, 'web'), name => name.endsWith('.css')), ...files(join(ROOT, 'packages/ui'), name => name.endsWith('.css'))];
  assert.ok(sheets.length > 10, 'no stylesheets found');
  const classes = new Set();
  for (const sheet of sheets) {
    const source = readFileSync(sheet, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)/g, '');
    for (const match of source.matchAll(/\.(-?[a-z_][\w-]*)/gi)) if (FRAME_LIKE.test(match[1])) classes.add(match[1]);
  }
  const known = new Set([...WAIT_CLASSES, ...Object.keys(NOT_FRAMES)]);
  const loose = [...classes].filter(name => !known.has(name)).sort();
  assert.deepEqual(loose, [], 'classify each in WAIT_CLASSES or NOT_FRAMES of scripts/press-rows.mjs');
  for (const name of Object.keys(NOT_FRAMES)) assert.ok(!WAIT_CLASSES.includes(name), `${name} is both a frame and not one`);
  for (const name of WAIT_CLASSES) assert.ok(classes.has(name), `${name} is in no stylesheet any more`);
  assert.equal(new Set(WAIT_CLASSES).size, WAIT_CLASSES.length);
  assert.ok(WAIT_SELECTOR.includes('[aria-busy="true"]'));
});
