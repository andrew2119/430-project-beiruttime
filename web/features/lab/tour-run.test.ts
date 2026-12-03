import { describe, expect, it } from 'vitest';
import { storyRun } from './run';
import { tourFor, tourSteps } from './tour';

const ids = {
  auctionWatch: '11111111-1111-4111-8111-111111111111',
  buyNowWatch: '22222222-2222-4222-8222-222222222222',
  offerWatch: '33333333-3333-4333-8333-333333333333',
  rivalWatch: '44444444-4444-4444-8444-444444444444',
  staffBusiness: '55555555-5555-4555-8555-555555555555',
};
const run = storyRun({ set: 'run-0a1b2c3d', ids })!;
const step = (id: string, steps = tourFor(run)) => steps.find(item => item.id === id)!;

describe('the tour of a story run', () => {
  it('is the shared demo tour with no run', () => {
    expect(tourFor(null)).toBe(tourSteps);
    expect(tourSteps.filter(item => item.sample !== 'guest' && item.sample.set !== 'demo')).toEqual([]);
  });
  it('gives the same list for the same run, and the same steps in the same order', () => {
    expect(tourFor(run)).toBe(tourFor(storyRun({ set: 'run-0a1b2c3d', ids })));
    expect(tourFor(run).map(item => item.id)).toEqual(tourSteps.map(item => item.id));
  });
  it('signs the buyer, seller, second buyer and shop staff in on the run set, and keeps the operator and approver on demo', () => {
    for (const item of tourFor(run)) {
      if (item.sample === 'guest') continue;
      const own = ['buyer', 'seller', 'rival', 'staff'].includes(item.sample.role);
      expect(item.sample.set, `${item.id} as ${item.sample.role}`).toBe(own ? run.set : 'demo');
    }
  });
  it('opens the run’s own records where a step names one', () => {
    expect(step('auction-bid').path).toBe(`/watches/${ids.auctionWatch}`);
    expect(step('auction-outbid').path).toBe(`/watches/${ids.auctionWatch}`);
    expect(step('buy-now').path).toBe(`/watches/${ids.buyNowWatch}`);
    expect(step('shop-sees-order').tourOrder?.organization).toBe(ids.staffBusiness);
    expect(step('care-request').path).toBe(`/services?business=${ids.staffBusiness}`);
    expect(step('care-request', tourSteps).path).toBe('/care/jobs');
    expect(step('make-offer').path).toBe(`/watches/${ids.offerWatch}`);
    expect(step('live-deal-popup').path).toBe(`/watches/${ids.rivalWatch}`);
  });
  it('keeps the shared records the run does not own', () => {
    expect(step('browse-watches', tourFor(run)).path).toBe(step('browse-watches', tourSteps).path);
    expect(step('watch-page').path).toBe(step('watch-page', tourSteps).path);
  });
});
