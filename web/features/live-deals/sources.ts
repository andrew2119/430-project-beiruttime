import type { Offer } from '@contracts/contracts-pricing/offers';
import type { Inbox, Notice } from '@contracts/contracts-comms/inbox';
import type { Session } from '@contracts/contracts-identity/accounts';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import type { Row } from './tracking';

export type Get = <T>(path: string) => Promise<T>;
/** One list of records read on every pass. */
export type Source = { id: string; read: () => Promise<Row[]> };
/** A list of watches that each need a read of their own. */
export type Shelf = { id: string; list: () => Promise<Source[]> };

const API = '/api/web/v1';
export const paths = {
  inbox: `${API}/communications/v1/inbox`,
  offers: `${API}/pricing/v1/offers`,
  orders: `${API}/orders/v1/orders`,
  availability: (listingId: string) => `${API}/orders/v1/listings/${encodeURIComponent(listingId)}/availability`,
  listings: `${API}/catalog/v1/seller/listings`,
  watch: (listingId: string) => `${API}/catalog/v1/discovery/watches/${encodeURIComponent(listingId)}`,
  auction: (auctionId: string) => `${API}/auction/v2/auctions/${encodeURIComponent(auctionId)}`,
  businesses: `${API}/identity/v2/businesses`,
};

export type Viewer = {
  id: string;
  /** Has offers of their own, as a buyer or as a private seller. */
  trades: boolean;
  privateSeller: boolean;
  /** Businesses this person sells for. */
  shops: string[];
  /** Businesses whose care jobs this person handles. */
  jobDesks: string[];
};

/** What the signed-in account may read, from the grants Identity put in its session. */
export function viewerOf(session: Session): Viewer {
  const { roles, organization_grants: grants, actor } = session.principal;
  const holding = (permission: string) => (grants ?? []).filter(grant => grant.permissions.includes(permission))
    .map(grant => grant.organization_id);
  return {
    id: actor.subject_id,
    trades: roles.includes('buyer') || roles.includes('private_seller'),
    privateSeller: roles.includes('private_seller'),
    shops: holding('identity.listings.publish'),
    jobDesks: holding('business.jobs.write'),
  };
}

const scoped = (path: string, shop: string | null) => (shop ? `${path}${path.includes('?') ? '&' : '?'}organization_id=${encodeURIComponent(shop)}` : path);
// Offer notices stay out: their pop-ups already come from the offer lists, so one change pops once.
const NOTICES: ReadonlySet<Notice['kind']> = new Set(['outbid', 'reservation_ready', 'payment_required', 'case_update']);

export function noticeRows(items: Notice[]): Row[] {
  return items.map(notice => ({
    key: notice.id, state: `${notice.resource_revision}|${notice.event_time}`, at: notice.event_time,
    deal: NOTICES.has(notice.kind) && !notice.cleared_at ? { kind: 'notice', notice } : undefined,
  }));
}

/** A buyer hears the answer to their own offer, a counter price included. A seller, or the shop's
 * staff, hears a new offer. */
export function offerRows(items: Offer[], viewer: string): Row[] {
  return items.map(offer => {
    const row: Row = { key: offer.id, state: offer.state };
    if (offer.buyer_id !== viewer) {
      if (offer.state === 'open') row.deal = { kind: 'offer-made', offer };
    } else if (offer.state === 'open' && offer.counter_minor != null) {
      // A counter price leaves the offer open, so the buyer's record of it carries the price as well.
      row.state = `open|counter:${offer.counter_minor}|${offer.counter_expires_at ?? ''}`;
      row.deal = { kind: 'offer-answered', offer, accepted: false, countered: true };
    // An offer the buyer made by agreeing to a counter price is their own answer, not news from the seller.
    } else if (offer.state === 'rejected' || offer.state === 'accepted' && !offer.agreed_counter) {
      row.deal = { kind: 'offer-answered', offer, accepted: offer.state === 'accepted' };
    }
    return row;
  });
}

export type OrderFact = { id: string; listing_id: string; buyer_id: string; seller_id: string; organization_id: string | null; state: string; order_kind: string };
const HELD: ReadonlySet<string> = new Set(['awaiting_notification', 'awaiting_payment', 'payment_unknown', 'paid_held']);

/** A private seller hears that their own watch has a new reservation, once per reservation. */
export function saleRows(items: OrderFact[], viewer: string): Row[] {
  return items.filter(order => order.seller_id === viewer && !order.organization_id && order.order_kind === 'sale').map(order => (HELD.has(order.state)
    ? { key: order.id, state: 'held', deal: { kind: 'watch-reserved', listingId: order.listing_id, order: { id: order.id, buyerId: order.buyer_id } } }
    : { key: order.id, state: order.state }));
}

type Availability = { status: 'available' | 'reserved' | 'fenced' };
export function availabilityRows(listingId: string, answer: Availability): Row[] {
  return [{ key: listingId, state: answer.status, deal: answer.status === 'reserved' ? { kind: 'watch-reserved', listingId } : undefined }];
}

export function inspectionRows(listingId: string, watch: Pick<WatchDetail, 'assurance'>): Row[] {
  const { kind, status } = watch.assurance;
  if (kind !== 'private_inspection') return [];
  const result = status === 'passed' || status === 'failed' || status === 'inconclusive' ? status : null;
  return [{ key: listingId, state: status, deal: result ? { kind: 'inspection', listingId, result } : undefined }];
}

type BusinessNotice = { id: string; organization_id: string; resource_revision: number; event_time: string; cleared_at: string | null };
export function jobRows(items: BusinessNotice[]): Row[] {
  return items.map(notice => ({
    key: notice.id, state: `${notice.resource_revision}|${notice.event_time}`, at: notice.event_time,
    deal: notice.cleared_at ? undefined : { kind: 'job', businessId: notice.organization_id },
  }));
}

export function sourcesFor(viewer: Viewer, get: Get): Source[] {
  const sources: Source[] = [{ id: 'inbox', read: async () => noticeRows((await get<Inbox>(`${paths.inbox}?limit=20`)).items) }];
  const offers = (id: string, shop: string | null): Source => ({
    id, read: async () => offerRows((await get<{ items: Offer[] }>(scoped(paths.offers, shop))).items, viewer.id),
  });
  if (viewer.trades) sources.push(offers('offers', null));
  if (viewer.privateSeller) sources.push({ id: 'sales', read: async () => saleRows((await get<{ items: OrderFact[] }>(paths.orders)).items, viewer.id) });
  for (const shop of viewer.shops) sources.push(offers(`offers:${shop}`, shop));
  for (const desk of viewer.jobDesks) sources.push({
    id: `jobs:${desk}`,
    read: async () => jobRows((await get<{ items: BusinessNotice[] }>(`${paths.inbox}/businesses/${encodeURIComponent(desk)}?limit=20`)).items),
  });
  return sources;
}

type Listed = { items: { id: string; status: string }[] };

/** The watches that carry no notice of their own: a shop's stock, whose reservations only show on
 * the watch itself, and a private seller's watches, whose inspection result does. */
export function shelvesFor(viewer: Viewer, get: Get): Shelf[] {
  const shelf = (id: string, shop: string | null, each: (listingId: string) => Source): Shelf => ({
    id, list: async () => (await get<Listed>(scoped(`${paths.listings}?limit=50`, shop))).items
      .filter(listing => listing.status === 'published').map(listing => each(listing.id)),
  });
  const shelves = viewer.shops.map(shop => shelf(`stock:${shop}`, shop, listingId => ({
    id: `stock:${listingId}`, read: async () => availabilityRows(listingId, await get<Availability>(paths.availability(listingId))),
  })));
  if (viewer.privateSeller) shelves.push(shelf('mine', null, listingId => ({
    id: `inspection:${listingId}`, read: async () => inspectionRows(listingId, await get<WatchDetail>(paths.watch(listingId))),
  })));
  return shelves;
}
