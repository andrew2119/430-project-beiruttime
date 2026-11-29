import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePress, p75 } from './press-compare.mjs';
import { packet } from './press-speed.mjs';

const BASE = 'a'.repeat(40);
const CHANGE = 'b'.repeat(40);
const context = { kind: 'press-walk', screen: '1440 by 900', delay: 150, rest: 400 };
const sample = (values, extra = {}) => ({ page: 'watches', screen: '1440 by 900', press: 'first', metric: 'content', values, ...extra });
const make = (revision, samples, own = context) => ({ schema: 1, revision, context: own, samples });

test('the 75th percentile is the nearest rank of the samples taken', () => {
  assert.equal(p75([10]), 10);
  assert.equal(p75([40, 10, 30, 20]), 30);
  assert.equal(p75([1, 2, 3, 4, 5]), 4);
  for (const bad of [[], [-1], [Number.NaN], ['3'], null]) assert.throws(() => p75(bad));
});

test('a change no slower at the 75th percentile passes', () => {
  const report = comparePress(make(BASE, [sample([40, 50, 60, 70])]), make(CHANGE, [sample([30, 40, 55, 90])]));
  assert.equal(report.passed, true);
  assert.deepEqual(report.comparisons, [{ timing: 'watches 1440 by 900 first content', base: 60, change: 55, delta: -5 }]);
});

test('a slower change, lost coverage, fewer samples or a new timing fails', () => {
  const base = make(BASE, [sample([40, 50, 60, 70])]);
  assert.equal(comparePress(base, make(CHANGE, [sample([40, 50, 61, 70])])).failures[0].reason, 'slower at the 75th percentile');
  assert.equal(comparePress(base, make(CHANGE, [sample([40], { press: 'again' })])).passed, false);
  assert.equal(comparePress(base, make(CHANGE, [sample([40, 50, 60])])).failures[0].reason, 'fewer samples on the change');
  assert.equal(comparePress(base, make(CHANGE, [sample([40, 50, 60, 70]), sample([1], { page: 'search' })])).failures[0].reason, 'no base figure');
});

test('packets from different contexts, or malformed ones, are refused', () => {
  const base = make(BASE, [sample([40])]);
  assert.throws(() => comparePress(base, make(CHANGE, [sample([40])], { ...context, delay: 100 })), /different contexts/);
  assert.throws(() => comparePress(base, make('main', [sample([40])])), /exact revision/);
  assert.throws(() => comparePress(base, make(CHANGE, [sample([40]), sample([50])])), /twice/);
  assert.throws(() => comparePress(base, make(CHANGE, [])), /samples/);
  assert.throws(() => comparePress(base, make(CHANGE, [sample([40], { page: '' })])), /no page/);
});

test('a walk becomes one sample per row, screen, press and timing, every run in it', () => {
  const row = { id: 'watches' };
  const run = ms => [{ row, first: { ms, change: 5 }, again: { ms: 20, change: 20 }, later: { missing: 'the content never showed' } }];
  const built = packet(BASE, { ...context }, [run(40), run(60)]);
  assert.deepEqual(built.samples.map(entry => `${entry.page} ${entry.press} ${entry.metric} ${entry.values.join(',')}`), ['watches first content 40,60', 'watches first change 5,5', 'watches again content 20,20', 'watches again change 20,20']);
});

test('the command exits 0 on a pass, 1 on a regression, 2 on a bad packet', () => {
  const dir = mkdtempSync(join(tmpdir(), 'press-compare-'));
  const script = fileURLToPath(new URL('./press-compare.mjs', import.meta.url));
  const write = (name, value) => { const file = join(dir, name); writeFileSync(file, JSON.stringify(value)); return file; };
  const status = (...files) => { try { execFileSync(process.execPath, [script, ...files], { stdio: 'pipe' }); return 0; } catch (error) { return error.status; } };
  try {
    const base = write('base.json', make(BASE, [sample([40, 50])]));
    assert.equal(status(base, write('same.json', make(CHANGE, [sample([40, 50])]))), 0);
    assert.equal(status(base, write('slow.json', make(CHANGE, [sample([40, 90])]))), 1);
    assert.equal(status(base, write('bad.json', { schema: 2 })), 2);
    assert.equal(status(base), 2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
