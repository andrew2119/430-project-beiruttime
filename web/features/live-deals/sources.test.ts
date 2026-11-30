import { describe, expect, it } from 'vitest';
import type { Session } from '@contracts/contracts-identity/accounts';
import type { Offer } from '@contracts/contracts-pricing/offers';
import type { Notice } from '@contracts/contracts-comms/inbox';
import {
  availabilityRows, inspectionRows, jobRows, noticeRows, offerRows, saleRows, shelvesFor, sourcesFor, viewerOf,
  type Get, type OrderFact,
} from './sources';
import { remember, type Seen } from './tracking';

const session = (roles: string[], grants: { organization_id: string; permissions: string[] }[] = []) => ({
  principal: { actor: { subject_id: 'me', session_id: 's', organization_id: null }, roles, permissions: [], organizations: [], organization_grants: grants },
}) as unknown as Session;
const offer = (facts: Partial<Offer>) => ({ id: 'o', buyer_id: 'other', seller_id: 'me', organization_id: null, state: 'open', ...facts }) as Offer;
const order = (facts: Partial<OrderFact>): OrderFact => ({
  id: 'r', listing_id: 'w', buyer_id: 'other', seller_id: 'me', organization_id: null, state: 'awaiting_payment', order_kind: 'sale', ...facts,
});
const recording = (answers: Record<string, unknown>) => {
  const asked: string[] = [];
  const get: Get = async <T,>(path: string) => {
    asked.push(path);
    return (answers[path] ?? { items: [] }) as T;
  };
  return { asked, get };
};

describe('who may read what', () => {
  /** Runs every read the account would make and answers with the addresses asked for. */
  const reads = async (signedIn: Session, answers: Record<string, unknown> = {}) => {
    const viewer = viewerOf(signedIn), { asked, get } = recording(answers);
    for (const source of sourcesFor(viewer, get)) await source.read();
    for (const shelf of shelvesFor(viewer, get)) for (const source of await shelf.list()) await source.read();
    return asked;
  };
  const api = '/api/web/v1';
  it('reads a buyer their own notices and offers only', async () => {
    expect(await reads(session(['buyer']))).toEqual([`${api}/communications/v1/inbox?limit=20`, `${api}/pricing/v1/offers`]);
  });
  it('reads a private seller their reservations and their own published watches', async () => {
    const asked = await reads(session(['private_seller']), {
      [`${api}/catalog/v1/seller/listings?limit=50`]: { items: [{ id: 'live', status: 'published' }, { id: 'hidden', status: 'draft' }] },
      [`${api}/catalog/v1/discovery/watches/live`]: { assurance: { kind: 'private_inspection', status: 'pending' } },
    });
    expect(asked).toEqual([
      `${api}/communications/v1/inbox?limit=20`, `${api}/pricing/v1/offers`, `${api}/orders/v1/orders`,
      `${api}/catalog/v1/seller/listings?limit=50`, `${api}/catalog/v1/discovery/watches/live`,
    ]);
  });
  it('reads for every business the person sells for and every job desk, naming the business', async () => {
    const shops = ['a', 'b', 'c', 'd'].map(organization_id => ({ organization_id, permissions: ['identity.listings.publish'] }));
    const asked = await reads(session([], [...shops, { organization_id: 'desk', permissions: ['business.jobs.write'] }]), {
      [`${api}/catalog/v1/seller/listings?limit=50&organization_id=d`]: { items: [{ id: 'live', status: 'published' }] },
      [`${api}/orders/v1/listings/live/availability`]: { status: 'reserved' },
    });
    expect(asked).toEqual([
      `${api}/communications/v1/inbox?limit=20`,
      ...['a', 'b', 'c', 'd'].map(shop => `${api}/pricing/v1/offers?organization_id=${shop}`),
      `${api}/communications/v1/inbox/businesses/desk?limit=20`,
      ...['a', 'b', 'c', 'd'].map(shop => `${api}/catalog/v1/seller/listings?limit=50&organization_id=${shop}`),
      `${api}/orders/v1/listings/live/availability`,
    ]);
  });
  it('turns a reserved shop watch into news', async () => {
    const viewer = viewerOf(session([], [{ organization_id: 'shop', permissions: ['identity.listings.publish'] }]));
    const { get } = recording({
      '/api/web/v1/catalog/v1/seller/listings?limit=50&organization_id=shop': { items: [{ id: 'live', status: 'published' }] },
      '/api/web/v1/orders/v1/listings/live/availability': { status: 'reserved' },
    });
    const [watch] = await shelvesFor(viewer, get)[0].list();
    expect((await watch.read())[0].deal).toEqual({ kind: 'watch-reserved', listingId: 'live' });
  });
});

describe('which records are worth a pop-up', () => {
  it('tells a seller about an open offer and stays quiet once it is answered', () => {
    expect(offerRows([offer({})], 'me')[0].deal?.kind).toBe('offer-made');
    expect(offerRows([offer({ state: 'accepted' })], 'me')[0].deal).toBeUndefined();
  });
  it('tells a buyer only the answer to their own offer', () => {
    const mine = (state: Offer['state']) => offerRows([offer({ buyer_id: 'me', seller_id: 'other', state })], 'me')[0].deal;
    expect(mine('open')).toBeUndefined();
    expect(mine('acceptance_pending')).toBeUndefined();
    expect(mine('expired')).toBeUndefined();
    expect(mine('accepted')).toMatchObject({ kind: 'offer-answered', accepted: true });
    expect(mine('rejected')).toMatchObject({ kind: 'offer-answered', accepted: false });
  });
  it('story step 12: the buyer hears a counter price the seller sends on an open offer', () => {
    const seen: Seen = {};
    const mine = (facts: Partial<Offer>) => offerRows([offer({ buyer_id: 'me', seller_id: 'other', ...facts })], 'me');
    expect(remember(seen, 'offers', mine({}))).toEqual([]);
    const [news] = remember(seen, 'offers', mine({ counter_minor: 450_000, counter_expires_at: '2026-12-02T10:00:00Z' }));
    expect(news?.deal).toMatchObject({ kind: 'offer-answered', accepted: false, countered: true });
    expect(remember(seen, 'offers', mine({ counter_minor: 450_000, counter_expires_at: '2026-12-02T10:00:00Z' }))).toEqual([]);
    // The seller's own side of the same offer says nothing new when they send the counter.
    const theirs = (facts: Partial<Offer>) => offerRows([offer(facts)], 'me');
    const desk: Seen = {};
    remember(desk, 'offers', theirs({}));
    expect(remember(desk, 'offers', theirs({ counter_minor: 450_000 }))).toEqual([]);
  });
  it('pops only the notice kinds that ask for a step, and never a cleared one', () => {
    const notice = (kind: Notice['kind'], cleared_at: string | null = null) => noticeRows([{ id: 'n', kind, cleared_at, resource_revision: 1, event_time: 't' } as Notice])[0].deal;
    for (const kind of ['outbid', 'reservation_ready', 'payment_required', 'case_update'] as const) expect(notice(kind)).toBeDefined();
    expect(notice('quote_ready')).toBeUndefined();
    expect(notice('bid_accepted')).toBeUndefined();
    expect(notice('outbid', '2026-11-29T10:00:00Z')).toBeUndefined();
  });
  it('leaves offer notices to the offer lists, so one offer change pops once', () => {
    const notice = (kind: Notice['kind']) => noticeRows([{ id: 'n', kind, cleared_at: null, resource_revision: 1, event_time: 't' } as Notice])[0].deal;
    for (const kind of ['offer_received', 'offer_accepted', 'offer_declined', 'offer_countered'] as const) expect(notice(kind)).toBeUndefined();
  });
  it('tells a private seller of a new reservation once, whatever its payment state', () => {
    const [first] = saleRows([order({ state: 'awaiting_notification' })], 'me');
    expect(first).toMatchObject({ key: 'r', state: 'held', deal: { kind: 'watch-reserved', listingId: 'w', order: { id: 'r', buyerId: 'other' } } });
    expect(saleRows([order({ state: 'paid_held' })], 'me')[0].state).toBe('held');
    expect(saleRows([order({ state: 'expired_released' })], 'me')[0].deal).toBeUndefined();
  });
  it('leaves purchases, shop orders and auction orders to their own notices', () => {
    expect(saleRows([order({ seller_id: 'other' }), order({ organization_id: 'shop' }), order({ order_kind: 'auction' })], 'me')).toEqual([]);
  });
  it('reads a reservation off the watch and an inspection result off its page', () => {
    expect(availabilityRows('w', { status: 'available' })[0].deal).toBeUndefined();
    expect(inspectionRows('w', { assurance: { kind: 'private_inspection', status: 'pending' } })[0].deal).toBeUndefined();
    expect(inspectionRows('w', { assurance: { kind: 'private_inspection', status: 'failed' } })[0].deal).toEqual({ kind: 'inspection', listingId: 'w', result: 'failed' });
    expect(inspectionRows('w', { assurance: { kind: 'official_business', status: 'onboarded' } })).toEqual([]);
  });
  it('announces an open business job and not a cleared one', () => {
    const facts = { id: 'j', organization_id: 'desk', resource_revision: 1, event_time: 't' };
    expect(jobRows([{ ...facts, cleared_at: null }])[0].deal).toEqual({ kind: 'job', businessId: 'desk' });
    expect(jobRows([{ ...facts, cleared_at: 't' }])[0].deal).toBeUndefined();
  });
});
