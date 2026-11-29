import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatMoney, placeName } from '../../packages/ui/src/foundation/numbers';

describe('one date and time form, always in Beirut', () => {
  it('writes the date, the time and the Beirut label in both languages', () => {
    expect(formatDateTime('2026-11-29T02:50:00Z', 'en')).toBe('29 Nov 2026, 4:50 AM Beirut');
    expect(formatDateTime('2026-11-29T02:50:00Z', 'ar')).toBe('٢٩ تشرين الثاني ٢٠٢٦، ٤:٥٠ ص بتوقيت بيروت');
    expect(formatDateTime('2026-11-29T10:05:00Z', 'en')).toBe('29 Nov 2026, 12:05 PM Beirut');
    expect(formatDateTime('2026-11-29T10:05:00Z', 'ar')).toBe('٢٩ تشرين الثاني ٢٠٢٦، ١٢:٠٥ م بتوقيت بيروت');
  });
  it('follows Beirut summer time and crosses midnight on the Beirut clock', () => {
    expect(formatDateTime('2026-07-01T21:30:00Z', 'en')).toBe('2 Jul 2026, 12:30 AM Beirut');
    expect(formatDate('2026-11-29T22:30:00Z', 'en')).toBe('30 Nov 2026');
  });
  it('reads instants given as numbers, dates and microsecond stamps the same way', () => {
    const at = Date.UTC(2026, 10, 29, 2, 50);
    for (const value of [at, new Date(at), '2026-11-29T02:50:00.123456Z', '2026-11-29T04:50:00+02:00']) expect(formatDateTime(value, 'en')).toBe('29 Nov 2026, 4:50 AM Beirut');
  });
  it('keeps a calendar date on its own day, without a time', () => {
    expect(formatDate('2026-11-29', 'en')).toBe('29 Nov 2026');
    expect(formatDate('2026-11-29', 'ar')).toBe('٢٩ تشرين الثاني ٢٠٢٦');
    expect(formatDateTime('2026-01-01', 'en')).toBe('1 Jan 2026');
  });
  it('shows the missing label for absent, impossible or unreadable values', () => {
    for (const value of [null, undefined, '', 'soon', '2026-02-29', Number.NaN]) {
      expect(formatDateTime(value, 'en')).toBe('—');
      expect(formatDate(value, 'ar', 'غير متاح')).toBe('غير متاح');
    }
  });
});

describe('one money form per language', () => {
  it('writes exact minor units with two decimals and the code after the number', () => {
    expect(formatMoney(210000, 'USD', 'en')).toBe('2,100.00 USD');
    expect(formatMoney(210000, 'USD', 'ar')).toBe('٢٬١٠٠٫٠٠ USD');
    expect(formatMoney(0, 'USD', 'en')).toBe('0.00 USD');
    expect(formatMoney(7, 'USD', 'ar')).toBe('٠٫٠٧ USD');
    expect(formatMoney(-150, 'USD', 'en')).toBe('-1.50 USD');
    expect(formatMoney(900000000000000000n, 'USD', 'en')).toBe('9,000,000,000,000,000.00 USD');
  });
  it('never rounds an unsafe or fractional amount and rejects a malformed code', () => {
    for (const minor of [null, undefined, 1.5, Number.NaN, 2 ** 53]) expect(formatMoney(minor, 'USD', 'en')).toBe('—');
    expect(formatMoney(100, 'usd', 'ar', 'غير متاح')).toBe('غير متاح');
  });
});

describe('known place names', () => {
  it('reads a known place in the reader language from any common spelling', () => {
    expect(placeName('Beirut', 'ar')).toBe('بيروت');
    expect(placeName(' beirut ', 'ar')).toBe('بيروت');
    expect(placeName('Saida', 'en')).toBe('Sidon');
    expect(placeName('صور', 'en')).toBe('Tyre');
    expect(placeName('Jbeil', 'ar')).toBe('جبيل');
  });
  it('keeps anything else exactly as the person wrote it', () => {
    expect(placeName('Hamra Street', 'ar')).toBe('Hamra Street');
    expect(placeName('', 'en')).toBe('—');
    expect(placeName(null, 'ar', 'غير متاح')).toBe('غير متاح');
  });
});
