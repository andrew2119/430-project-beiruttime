import { expect, it, vi } from 'vitest';
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn()}));
import { payoutStatus, payoutsRead, reasons, windowState } from './read';

it('keys the payouts read to the operator’s access and never warms it',()=>{
  const read=payoutsRead('current-access');
  expect(read.key).toEqual(['shop-payouts.v1','current-access']);
  expect(read.warm).toBe('open-only');
});

it('tells released, ready and held payouts apart',()=>{
  expect(payoutStatus([])).toBe('ready');
  expect(payoutStatus(['window_open'])).toBe('blocked');
  expect(payoutStatus(['release_exists','window_open'])).toBe('done');
});

it('names each reason once and reads a moved record as a stale one',()=>{
  expect(reasons(['binding_changed','stale_revision','release_exists','window_open'])).toEqual(['stale_revision','window_open']);
});

it('places the buyer’s window against the current time',()=>{
  const now=Date.parse('2026-11-30T12:00:00Z');
  expect(windowState(null,now)).toBe('none');
  expect(windowState('2026-12-01T00:00:00Z',now)).toBe('open');
  expect(windowState('2026-11-30T12:00:00Z',now)).toBe('closed');
});
