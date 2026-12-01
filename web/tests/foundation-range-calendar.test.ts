import { describe, expect, it } from 'vitest';
import { addDays, dayTime, daysBetween, monthCells, ordered, readout, shiftMonth, type RangeCalendarMessages } from '../../packages/ui/src/foundation/range-calendar';

const messages: RangeCalendarMessages = { previous: 'Previous month', next: 'Next month', pickFirst: 'Pick the first day', pickLast: 'pick the last day', days: count => `${count} days` };

describe('the range calendar', () => {
  it('always draws six weeks from the Sunday on or before the first of the month', () => {
    // 1 November 2026 is a Sunday; 1 December 2026 is a Tuesday; February 2026 fits in four weeks.
    for (const [month, first, last] of [['2026-11', '2026-11-01', '2026-12-12'], ['2026-12', '2026-11-29', '2027-01-09'], ['2026-02', '2026-02-01', '2026-03-14']]) {
      const cells = monthCells(month);
      expect(cells).toHaveLength(42);
      expect([cells[0], cells[41]]).toEqual([first, last]);
      expect(new Date(`${cells[0]}T00:00:00Z`).getUTCDay()).toBe(0);
    }
  });

  it('turns months across a year end', () => {
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('accepts only real days', () => {
    expect(dayTime('2026-02-29')).toBeNull();
    expect(dayTime('2028-02-29')).not.toBeNull();
    expect(dayTime('')).toBeNull();
  });

  it('orders the two ends and counts both of them', () => {
    expect(ordered('2026-12-12', '2026-12-05')).toEqual(['2026-12-05', '2026-12-12']);
    expect(daysBetween('2026-12-05', '2026-12-12')).toBe(8);
    expect(daysBetween('2026-12-05', '2026-12-05')).toBe(1);
  });

  it('says what to pick next, then the range and its length', () => {
    expect(readout('en', messages, null, '', '')).toBe('Pick the first day');
    expect(readout('en', messages, '2026-12-05', '', '')).toBe('Sat, Dec 5 - pick the last day');
    expect(readout('en', messages, null, '2026-12-05', '2026-12-12')).toBe('Sat, Dec 5 - Sat, Dec 12 · 8 days');
    expect(readout('ar', messages, null, '2026-12-05', '2026-12-05')).toMatch(/^\S.*٥.* · 1 days$/);
  });
});
