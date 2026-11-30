import { beforeEach, describe, expect, it, vi } from 'vitest';
import { samplePagePath, sampleTab } from '@/features/identity/sample-accounts';
import { demoLabOn } from './demo-lab';
import { forgetLabKey, keepLabKey } from './key';
import { barePath, currentStep, popupDoes, readProgress, restart, routeDoes, seatFits, setHidden, tick } from './progress';
import { reviewItems, tourSteps } from './tour';
import type { LabStep } from './types';

vi.mock('next/dynamic', () => ({ default: () => () => null }));

const stored = new Map<string, string>();
const sent: string[] = [];
beforeEach(() => {
  stored.clear(); sent.length = 0;
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => { stored.set(name, String(value)); },
    removeItem: (name: string) => { stored.delete(name); },
  });
  vi.stubGlobal('window', { dispatchEvent: (event: Event) => { sent.push(event.type); return true; }, addEventListener() {}, removeEventListener() {} });
});

const step = (id: string, done: LabStep['done'], role: LabStep['sample']['role'] = 'buyer'): LabStep =>
  ({ id, title: { en: id, ar: id }, line: { en: id, ar: id }, sample: { set: 'demo', role }, path: '/watches', done });
const steps = [step('one', { kind: 'route', path: '/watches' }), step('two', { kind: 'popup', deal: 'watch-reserved' }), step('three', { kind: 'route', path: '/offers/', prefix: true }, 'seller')];

describe('Lab switch', () => {
  it('is on only where the demo web service sets it on', () => {
    expect(demoLabOn({ BT_DEMO_LAB: 'on' })).toBe(true);
    for (const value of [undefined, '', 'off', 'true', '1', 'ON']) expect(demoLabOn({ BT_DEMO_LAB: value })).toBe(false);
    expect(demoLabOn({})).toBe(false);
  });
});

describe('tour progress', () => {
  it('ticks steps in order only, shares them through storage, and starts again on restart', () => {
    expect(currentStep(steps, readProgress())?.id).toBe('one');
    tick(steps, 'two');
    expect(readProgress().done).toEqual([]);
    tick(steps, 'one');
    expect(readProgress().done).toEqual(['one']);
    expect(currentStep(steps, readProgress())?.id).toBe('two');
    expect(sent).toContain('bt:lab-progress');
    setHidden(true);
    expect(readProgress()).toEqual({ done: ['one'], hidden: true });
    restart();
    expect(readProgress()).toEqual({ done: [], hidden: false });
  });
  it('reads damaged storage as a fresh tour', () => {
    for (const raw of ['{', 'null', '[]', '{"done":"one"}', '{"done":[1,"one"]}']) {
      stored.set('bt-lab-progress', raw);
      expect(readProgress().done.every(id => typeof id === 'string')).toBe(true);
    }
  });
  it('matches a page by its path without the locale', () => {
    expect(barePath('/ar/offers/7')).toBe('/offers/7');
    expect(barePath('/en')).toBe('/');
    expect(barePath('/english')).toBe('/english');
    expect(routeDoes(steps[0], '/watches')).toBe(true);
    expect(routeDoes(steps[0], '/watches/9')).toBe(false);
    expect(routeDoes(steps[2], '/offers/12')).toBe(true);
    expect(routeDoes(steps[2], '/offersx')).toBe(false);
    expect(routeDoes(steps[1], '/watches')).toBe(false);
  });
  it('ticks a pop-up step on its own kind of news only', () => {
    expect(popupDoes(steps[1], 'watch-reserved')).toBe(true);
    expect(popupDoes(steps[1], 'offer-made')).toBe(false);
    expect(popupDoes(steps[0], 'watch-reserved')).toBe(false);
  });
  it('lets a sample tab tick only its own person\'s steps, and the presenter\'s tab any', () => {
    expect(seatFits(steps[2], { set: 'demo', role: 'seller' })).toBe(true);
    expect(seatFits(steps[2], { set: 'demo', role: 'buyer' })).toBe(false);
    expect(seatFits(steps[2], { set: 'click-test', role: 'seller' })).toBe(false);
    expect(seatFits(steps[2], null)).toBe(true);
  });
});

describe('kit key', () => {
  it('keeps only a key of the right shape and forgets it on request', () => {
    expect(keepLabKey('short')).toBe(false);
    expect(stored.has('bt-lab-key')).toBe(false);
    expect(keepLabKey(` ${'k'.repeat(40)} `)).toBe(true);
    expect(stored.get('bt-lab-key')).toBe('k'.repeat(40));
    forgetLabKey();
    expect(stored.has('bt-lab-key')).toBe(false);
  });
});

describe('tour content', () => {
  it('gives every step and review entry a unique id, both languages, a reachable person and a same-site page', () => {
    for (const list of [tourSteps, reviewItems]) {
      const ids = list.map(entry => entry.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const entry of list) {
        expect(entry.title.en && entry.title.ar && entry.line.en && entry.line.ar).toBeTruthy();
        expect(samplePagePath(entry.path)).toBe(entry.path);
        const seat = sampleTab(entry.sample.set, entry.sample.role);
        expect(seat.site || seat.email !== null).toBe(true);
      }
    }
    for (const entry of tourSteps) if (entry.done.kind === 'route') expect(entry.done.path.startsWith('/')).toBe(true);
  });
});

describe('kit key on the page', () => {
  it('builds a sample tab link only at the click, so no link address on the page carries the key', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('./lab.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/ButtonLink|href=\{/);
    expect(source).toContain("window.open(sampleTabHref(");
    expect(source).toContain("'noopener,noreferrer'");
  });
});
