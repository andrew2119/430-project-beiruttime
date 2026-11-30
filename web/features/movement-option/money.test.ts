import { describe, expect, it } from 'vitest';
import { formatMinor } from './money';

describe('indicative dollar amounts', () => {
  it('keeps every cent up to the largest exact integer', () => {
    const worked = [
      [0, '0.00 USD', '٠٫٠٠ USD'],
      [1, '0.01 USD', '٠٫٠١ USD'],
      [99, '0.99 USD', '٠٫٩٩ USD'],
      [100, '1.00 USD', '١٫٠٠ USD'],
      [25000, '250.00 USD', '٢٥٠٫٠٠ USD'],
      [123456789, '1,234,567.89 USD', '١٬٢٣٤٬٥٦٧٫٨٩ USD'],
      [Number.MAX_SAFE_INTEGER, '90,071,992,547,409.91 USD', '٩٠٬٠٧١٬٩٩٢٬٥٤٧٬٤٠٩٫٩١ USD'],
    ] as const;
    for (const [minor, en, ar] of worked) {
      expect(formatMinor(minor, 'USD', 'en')).toBe(en);
      expect(formatMinor(minor, 'USD', 'ar')).toBe(ar);
    }
  });
  it('keeps raw minor units and the supplied label for legacy amounts', () => {
    expect(formatMinor(25000000, 'LBP', 'en', 'minor units')).toBe('25,000,000 LBP · minor units');
    expect(formatMinor(25000000, 'LBP', 'ar', 'وحدات صغرى')).toBe('٢٥٬٠٠٠٬٠٠٠ LBP · وحدات صغرى');
  });
  it('rejects invalid amounts and unsupported currencies', () => {
    for (const minor of [Infinity, NaN, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => formatMinor(minor, 'USD', 'en')).toThrow(RangeError);
    }
    expect(() => formatMinor(100, 'EUR' as 'USD', 'en')).toThrow(RangeError);
  });
});
