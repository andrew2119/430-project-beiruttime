import { describe, expect, it } from 'vitest';
import { beirutClock, beirutInstants } from '../features/orders/beirut-time';

describe('a typed Beirut time',()=>{
  it('keeps the winter and summer offsets',()=>{
    expect(beirutInstants('2026-11-30','09:05')).toEqual(['2026-11-30T07:05:00.000Z']);
    expect(beirutInstants('2026-07-01','09:05')).toEqual(['2026-07-01T06:05:00.000Z']);
    expect(beirutClock(Date.parse('2026-11-30T22:30:00Z'))).toEqual({date:'2026-12-01',time:'00:30'});
  });
  it('gives both instants of the hour the clocks repeat, earliest first',()=>{
    // Summer time ends after the last Saturday of October: 23:00 to 24:00 happens twice.
    expect(beirutInstants('2026-10-24','23:30')).toEqual(['2026-10-24T20:30:00.000Z','2026-10-24T21:30:00.000Z']);
  });
  it('gives nothing for a date or time that does not exist',()=>{
    expect(beirutInstants('2026-02-30','09:05')).toEqual([]);
    expect(beirutInstants('2026-11-30','25:00')).toEqual([]);
    // Summer time starts at the end of the last Saturday of March: the first hour of Sunday is skipped.
    expect(beirutInstants('2026-03-29','00:30')).toEqual([]);
    expect(beirutInstants('','09:05')).toEqual([]);
  });
});
