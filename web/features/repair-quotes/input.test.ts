import { describe, expect, it } from 'vitest';
import { repairMinor } from './input';

describe('repair amounts', () => {
  it('reads dollars and cents, Arabic digits included, as whole cents', () => {
    expect(repairMinor('120')).toBe(12000);
    expect(repairMinor(' 120.5 ')).toBe(12050);
    expect(repairMinor('١٢٠.٢٥')).toBe(12025);
  });

  it('refuses anything that is not a plain amount within the limit', () => {
    for (const value of ['', '-1', '1.234', '1,000', 'abc', '90000000000.01']) expect(() => repairMinor(value)).toThrow('invalidMoney');
  });
});
