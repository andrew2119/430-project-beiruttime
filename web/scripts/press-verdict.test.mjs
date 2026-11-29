import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JUMP, reading, selectAttemptPresses, verdict } from './press-verdict.mjs';

const ORIGIN = 'http://127.0.0.1:3000';
const at = (path, from, to, extra = {}) => ({ url: `${ORIGIN}${path}`, type: 'fetch', from, to, status: 200, stored: false, ...extra });
const raw = (extra = {}) => ({ path: '/en/watches', pressed: 1000, shown: 40, watched: 12, armed: -400, frames: [{ at: 40, wait: '', content: true, moved: false }], shifts: [], answers: [], before: [], navigations: [], ...extra });

test('a press that waited for nothing reads clean', () => {
  const read = reading(raw(), ORIGIN);
  assert.deepEqual([read.ms, read.change, read.page, read.data, read.early, read.frame, read.dropped, read.jump], [40, 40, [], [], [], [], false, 0]);
});

test('a press that never landed, never showed, or recorded nothing is missing, not clean', () => {
  assert.ok(reading(raw({ pressed: null }), ORIGIN).missing);
  assert.ok(reading(raw({ shown: null }), ORIGIN).missing);
  assert.ok(reading(raw({ watched: 0 }), ORIGIN).missing);
});

test('a data read that lands between the press and the content was waited for', () => {
  const read = reading(raw({ shown: 300, answers: [at('/api/web/v1/catalog/v1/discovery/watches', 10, 200)] }), ORIGIN);
  assert.deepEqual(read.data, ['/api/web/v1/catalog/v1/discovery/watches']);
  assert.deepEqual(read.early, []);
});

test('a read begun while the pointer rested but landing after the press is an early read', () => {
  const read = reading(raw({ shown: 300, answers: [at('/api/web/v1/catalog/v1/discovery/watches', -100, 50)] }), ORIGIN);
  assert.deepEqual(read.early, ['/api/web/v1/catalog/v1/discovery/watches']);
});

test('background reads, stored answers and answers after the content are never waited for', () => {
  const read = reading(raw({ shown: 300, answers: [at('/api/web/v1/status/services', 10, 100), at('/api/health', 10, 100), at('/api/web/v1/x', 10, 100, { stored: true }), at('/api/web/v1/y', 10, 400)] }), ORIGIN);
  assert.deepEqual(read.data, []);
});

test('code that lands after the press counts as the page', () => {
  const read = reading(raw({ shown: 300, answers: [at('/_next/static/chunks/a.js', 10, 100, { type: 'script' }), at('/_next/static/media/f.woff2', 10, 100, { type: 'css' })] }), ORIGIN);
  assert.deepEqual(read.page, ['/_next/static/chunks/a.js']);
});

test('only the destination\'s own page answer already on its way counts', () => {
  const read = reading(raw({ shown: 300, answers: [at('/en/watches?_rsc=1', -20, 100), at('/en/business?_rsc=1', -20, 100), at('/en/watches?_rsc=2', 5, 100)] }), ORIGIN);
  assert.deepEqual(read.page, ['/en/watches']);
});

test('a frame, a drop and a jump after the content are each recorded', () => {
  const read = reading(raw({ shown: 100, frames: [{ at: 5, wait: 'bt-page-wait', content: false, moved: false }, { at: 100, wait: '', content: true, moved: false }, { at: 400, wait: '', content: false, moved: false }], shifts: [{ at: 200, value: 0.04 }, { at: 300, value: 0.03 }, { at: 110, value: 0.5 }] }), ORIGIN);
  assert.deepEqual(read.frame, ['bt-page-wait']);
  assert.equal(read.change, 5);
  assert.equal(read.dropped, true);
  assert.equal(read.jump, 0.07);
  assert.ok(read.jump >= JUMP);
});

test('a fresh read counts from the six-minute mark on, never from before it', () => {
  const later = reading(raw({ marked: -2000, answers: [at('/api/web/v1/catalog/v1/discovery/watches', -1500, -1400), at('/api/web/v1/old', -3000, 10)] }), ORIGIN);
  assert.equal(later.fresh.length, 1);
  assert.match(later.fresh[0], /discovery\/watches/);
  const failed = reading(raw({ marked: -2000, answers: [at('/api/web/v1/catalog/v1/discovery/watches', -1500, -1400, { status: 500 })] }), ORIGIN);
  assert.deepEqual(failed.fresh, []);
});

test('a second load answered by the server counts as fresh for a row opened by its address', () => {
  const read = reading(raw({ pressed: 0, document: { from: 0, to: 30, status: 200, stored: false } }), ORIGIN);
  assert.deepEqual(read.fresh, ['/en/watches 0-30']);
  assert.deepEqual(reading(raw({ pressed: 0, document: { from: 0, to: 30, status: 200, stored: true } }), ORIGIN).fresh, []);
});

const clean = { ms: 40, page: [], data: [], early: [], frame: [], dropped: false, jump: 0, waits: [], fresh: ['/api/web/v1/a 1-2'] };

test('a row that waited for nothing passes every column', () => {
  assert.deepEqual(verdict({ first: clean, again: clean, later: clean }), { code: true, intent: true, kept: true, refresh: true, frame: true, steady: true });
});

test('each column fails on its own evidence', () => {
  assert.equal(verdict({ first: { ...clean, page: ['/en/watches'] }, again: clean, later: clean }).code, false);
  assert.equal(verdict({ first: { ...clean, data: ['/api/web/v1/a'] }, again: clean, later: clean }).intent, false);
  assert.equal(verdict({ first: clean, again: { ...clean, data: ['/api/web/v1/a'] }, later: clean }).kept, false);
  assert.equal(verdict({ first: clean, again: clean, later: { ...clean, fresh: [] } }).refresh, false);
  assert.equal(verdict({ first: clean, again: clean, later: { ...clean, fresh: [] } }, { fixed: true }).refresh, true);
  assert.equal(verdict({ first: clean, again: clean, later: { ...clean, frame: ['bt-placeholder'] } }).frame, false);
  assert.equal(verdict({ first: { ...clean, frame: ['bt-placeholder'] }, again: clean, later: clean }).frame, true);
  assert.equal(verdict({ first: clean, again: { ...clean, jump: JUMP }, later: clean }).steady, false);
});

test('a press never made fails, never passes by absence', () => {
  const judged = verdict({ first: clean, again: { missing: 'the content never showed' } });
  assert.equal(judged.kept, false);
  assert.equal(judged.refresh, false);
  assert.equal(judged.frame, false);
});

test('a row opened by its address has no press columns', () => {
  const judged = verdict({ first: clean, again: clean }, { byAddress: true });
  assert.deepEqual(judged, { code: null, intent: null, kept: null, refresh: true, frame: true, steady: true });
  assert.equal(verdict({ first: clean, again: { ...clean, frame: ['bt-page-wait'] } }, { byAddress: true }).frame, false);
});

test('an early read counts only when every attempt shared it', () => {
  const early = path => ({ ...clean, data: [path], early: [path], waits: [`${path} -50-20`] });
  const kept = selectAttemptPresses([{ first: early('/api/a'), again: clean, later: clean }, { first: early('/api/a'), again: clean, later: clean }]);
  assert.deepEqual(kept.first.early, ['/api/a']);
  const dropped = selectAttemptPresses([{ first: clean, again: clean, later: clean }, { first: early('/api/a'), again: clean, later: clean }]);
  assert.deepEqual([dropped.first.early, dropped.first.data, dropped.first.waits], [[], [], []]);
  assert.equal(selectAttemptPresses([{ first: clean }]).first, clean);
});
