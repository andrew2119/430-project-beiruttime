import { describe, expect, it } from '../../../../web/node_modules/vitest/dist/index.js';
import { validateRegistrations } from '../../../../web/registry-loader';
import registration from '../../../../web/registrations/L19';
import manifest from '../../../../contracts/registrations/L19.json';
import identity from '../../../../web/registrations/L01';
import business from '../../../../web/registrations/L02';

describe('published discovery bounds', () => {
  it('validates the assembled fragment alongside the existing owners', () => {
    const entries = [identity, business, registration];
    expect(validateRegistrations(entries)).toEqual(entries);
    expect(entries.map(entry => entry.lane)).toEqual(['L01', 'L02', 'L19']);
  });
  it.each(Array.from({ length: 26 }, (_, number) => number))(
    'admits published lane %i through the runtime validator', (number: number) => {
    const entries = [{
      ...registration,
      lane: `L${String(number).padStart(2, '0')}` as const,
      namespace: `fixture-lane-${number}`,
    }];
    expect(validateRegistrations(entries)).toEqual(entries);
  });

  it('validates the actual fragment without changing its lane identity', () => {
    expect(registration.lane).toBe('L19');
    expect(registration.lane).toBe(manifest.lane);
    expect(validateRegistrations([registration])).toEqual([registration]);
  });

  it('validates all published lanes together without changing their identities', () => {
    const entries = Array.from({ length: 26 }, (_, number) => ({
      ...registration,
      lane: `L${String(number).padStart(2, '0')}` as const,
      namespace: `fixture-lane-${number}`,
    }));
    expect(validateRegistrations(entries)).toEqual(entries);
  });

  it('rejects unpublished lanes and duplicate namespaces', () => {
    for (const lane of ['L26', 'L99', 'L1'] as const) {
      expect(() => validateRegistrations([{ ...registration, lane }])).toThrow();
    }
    const entry = { ...registration, lane: 'L00' as const };
    expect(() => validateRegistrations([entry, entry])).toThrow();
  });
});
