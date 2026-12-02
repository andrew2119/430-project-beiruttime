import { describe, expect, it } from 'vitest';
import { storyRun } from './run';

const ids = {
  auctionWatch: '11111111-1111-4111-8111-111111111111',
  buyNowWatch: '22222222-2222-4222-8222-222222222222',
  offerWatch: '33333333-3333-4333-8333-333333333333',
  rivalWatch: '44444444-4444-4444-8444-444444444444',
  staffBusiness: '55555555-5555-4555-8555-555555555555',
};

describe('a story run answer', () => {
  it('is a run only with a run set and every id a lowercase uuid', () => {
    expect(storyRun({ set: 'run-0a1b2c3d', ids })?.set).toBe('run-0a1b2c3d');
    expect(storyRun({ set: 'run-0a1b2c3d' })).toBeNull();
    expect(storyRun({ set: 'demo', ids })).toBeNull();
    expect(storyRun({ set: 'run-0a1b2c3d', ids: { ...ids, offerWatch: 'needs-id-offer' } })).toBeNull();
    expect(storyRun(null)).toBeNull();
  });
  it('keeps only the five ids, nothing else the server added', () => {
    const run = storyRun({ set: 'run-0a1b2c3d', ids: { ...ids, extra: ids.offerWatch } });
    expect(Object.keys(run!.ids).sort()).toEqual(Object.keys(ids).sort());
  });
});
