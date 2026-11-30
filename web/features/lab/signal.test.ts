import { describe, expect, it } from 'vitest';
import { actionDoes } from './progress';
import { hearLabSignals, labActions, labSignal, type LabAction } from './signal';
import { tourSteps } from './tour';
import type { LabStep } from './types';

describe('Lab action signal', () => {
  it('does nothing while no Lab hears it, and reaches the Lab only while it listens', () => {
    expect(() => labSignal('bid-placed')).not.toThrow();
    const heard: LabAction[] = [];
    const stop = hearLabSignals(action => { heard.push(action); });
    labSignal('offer-sent');
    stop();
    labSignal('report-sent');
    expect(heard).toEqual(['offer-sent']);
  });

  it('ticks only the step waiting for that very action', () => {
    const step: LabStep = { id: 'bid', title: { en: 'Bid', ar: 'زايد' }, line: { en: 'Bid', ar: 'زايد' }, sample: { set: 'demo', role: 'buyer' }, path: '/watches', done: { kind: 'action', action: 'bid-placed' } };
    expect(actionDoes(step, 'bid-placed')).toBe(true);
    expect(actionDoes(step, 'offer-sent')).toBe(false);
    expect(actionDoes({ ...step, done: { kind: 'route', path: '/watches' } }, 'bid-placed')).toBe(false);
  });

  it('gives every action a tour step that waits for it', () => {
    const waited = new Set(tourSteps.flatMap(step => step.done.kind === 'action' ? [step.done.action] : []));
    for (const action of labActions) expect(waited.has(action)).toBe(true);
  });
});
