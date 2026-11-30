import { describe, expect, it } from 'vitest';
import type { Offer } from '@contracts/contracts-pricing/offers';
import type { Notice } from '@contracts/contracts-comms/inbox';
import { popupFor } from './messages';
import type { Get } from './sources';

const KARIM = 'f45cd555-8b5c-5a27-905c-1fd480191ca6';
const LISTING = '/api/web/v1/catalog/v1/discovery/watches/w';
const watch = (kind: 'private' | 'dealer', display_name: string) => ({ brand: 'Omega', model: 'Seamaster', seller: { display_name, kind } });
const answering = (answers: Record<string, unknown>): Get => async <T,>(path: string) => {
  if (!(path in answers)) throw Object.assign(new Error('missing'), { status: 404 });
  return answers[path] as T;
};
const offer = (facts: Partial<Offer> = {}) => ({
  id: 'o', listing_id: 'w', buyer_id: KARIM, seller_id: 'seller', organization_id: null, state: 'open', order_id: null,
  quote: { price_minor: 420_000 }, ...facts,
}) as unknown as Offer;
const notice = (kind: Notice['kind'], resource_id = 'x') => ({ id: 'n', kind, resource_id }) as Notice;

describe('the words of a pop-up', () => {
  it('tells a private seller who wants to deal, how much and on which watch', async () => {
    const popup = await popupFor({ kind: 'offer-made', offer: offer() }, 'en', answering({ [LISTING]: watch('private', 'A private seller') }));
    expect(popup).toMatchObject({
      title: 'Karim wants to make a deal: 4,200.00 USD offer on your Omega Seamaster',
      description: 'Accept or decline it in your offers.', action: 'Open offers', href: '/offers',
    });
  });
  it('names the real business with its demo note and opens that business\'s offers', async () => {
    const popup = await popupFor({ kind: 'offer-made', offer: offer({ buyer_id: 'someone', organization_id: 'shop' }) }, 'en',
      answering({ [LISTING]: watch('dealer', 'Watch Me Lebanon') }));
    expect(popup.title).toBe('A buyer wants to make a deal: 4,200.00 USD offer on your Omega Seamaster');
    expect(popup.description).toBe('Business: Watch Me Lebanon (Demo profile, not affiliated). Accept or decline it in your offers.');
    expect(popup.href).toBe('/offers?organization_id=shop');
  });
  it('tells a buyer that the business answered, and opens the reservation', async () => {
    const popup = await popupFor({ kind: 'offer-answered', offer: offer({ order_id: 'r' }), accepted: true }, 'en',
      answering({ [LISTING]: watch('dealer', 'Watch Me Lebanon') }));
    expect(popup.title).toBe('Watch Me Lebanon accepted your offer');
    expect(popup.description).toBe('4,200.00 USD for the Omega Seamaster. Seller: Watch Me Lebanon (Demo profile, not affiliated).');
    expect(popup).toMatchObject({ action: 'Open reservation', href: '/checkout/r' });
  });
  it('tells a buyer the counter price the seller asks for, and opens their offers', async () => {
    const popup = await popupFor({ kind: 'offer-answered', offer: offer({ counter_minor: 450_000 }), accepted: false, countered: true }, 'en',
      answering({ [LISTING]: watch('dealer', 'Watch Me Lebanon') }));
    expect(popup.title).toBe('Watch Me Lebanon sent you a counter price');
    expect(popup.description).toBe('4,500.00 USD for the Omega Seamaster. Seller: Watch Me Lebanon (Demo profile, not affiliated). Accept or decline it in your offers before it ends.');
    expect(popup).toMatchObject({ action: 'Open offers', href: '/offers' });
  });
  it('adds no demo note to a business that is not one of the real ones', async () => {
    const popup = await popupFor({ kind: 'offer-answered', offer: offer(), accepted: false }, 'en', answering({ [LISTING]: watch('dealer', 'Zayzafoun') }));
    expect(popup.title).toBe('Zayzafoun declined your offer');
    expect(popup.description).not.toContain('affiliated');
    expect(popup.href).toBe('/offers');
  });
  it('tells a seller who reserved the watch', async () => {
    const popup = await popupFor({ kind: 'watch-reserved', listingId: 'w', order: { id: 'r', buyerId: KARIM } }, 'en',
      answering({ [LISTING]: watch('private', 'A private seller') }));
    expect(popup).toMatchObject({ title: 'Karim reserved your Omega Seamaster', href: '/checkout/r' });
  });
  it('tells shop staff that stock was reserved', async () => {
    const popup = await popupFor({ kind: 'watch-reserved', listingId: 'w' }, 'en', answering({ [LISTING]: watch('dealer', 'Tedoro') }));
    expect(popup).toMatchObject({ title: 'Your Omega Seamaster was just reserved', action: 'Open watch', href: '/watches/w' });
    expect(popup.description).toBe('Business: Tedoro (Demo profile, not affiliated). A buyer is holding it now.');
  });
  it('names the business that was chosen for a job', async () => {
    const popup = await popupFor({ kind: 'job', businessId: 'desk' }, 'en',
      answering({ '/api/web/v1/identity/v2/businesses': { items: [{ id: 'desk', public_name: 'Maison Cadrans' }] } }));
    expect(popup.description).toBe('Business: Maison Cadrans (Demo profile, not affiliated). The request is in your inbox.');
    expect(popup.href).toBe('/inbox');
  });
  it('follows an outbid notice to the watch', async () => {
    const popup = await popupFor({ kind: 'notice', notice: notice('outbid', 'lot') }, 'en', answering({
      '/api/web/v1/auction/v2/auctions/lot': { listing_id: 'w' }, [LISTING]: watch('private', 'A private seller'),
    }));
    expect(popup).toMatchObject({ title: 'You have been outbid on the Omega Seamaster', description: 'Open the watch to see the latest bid.', href: '/watches/w' });
  });
  it('reads the order inside its answer for a reservation and a payment', async () => {
    const get = answering({
      '/api/web/v1/orders/v1/orders/r': { order: { listing_id: 'w' }, history: [] }, [LISTING]: watch('dealer', 'Atamian'),
    });
    const held = await popupFor({ kind: 'notice', notice: notice('reservation_ready', 'r') }, 'en', get);
    expect(held).toMatchObject({ title: 'The Omega Seamaster was reserved for you', href: '/checkout/r' });
    const paying = await popupFor({ kind: 'notice', notice: notice('payment_required', 'r') }, 'en', get);
    expect(paying).toMatchObject({ title: 'Payment was requested for the Omega Seamaster', action: 'Open payment' });
    expect(paying.description).toBe('Open it to see where it stands. Payments here are simulated. No money moves. Seller: Atamian (Demo profile, not affiliated).');
  });
  it('opens a case only where the notice service points to a known page', async () => {
    const open = async (url: string) => {
      const popup = await popupFor({ kind: 'notice', notice: notice('case_update') }, 'en',
        answering({ '/api/web/v1/communications/v1/inbox/n/destination': { url } }));
      return (popup.href as () => Promise<string>)();
    };
    for (const page of ['/buyer', '/seller/verification', '/operations/verification']) expect(await open(page)).toBe(page);
    for (const other of ['/buying/cases/1', '/buyerx', '/buyer/../account', 'https://elsewhere.example/', '//elsewhere.example/buyer']) {
      expect(await open(other)).toBe('/inbox');
    }
  });
  it('says what it knows when a record cannot be read, and invents nothing', async () => {
    const popup = await popupFor({ kind: 'offer-made', offer: offer({ buyer_id: 'someone' }) }, 'en', answering({}));
    expect(popup.title).toBe('A buyer wants to make a deal: 4,200.00 USD offer on your watch');
    const held = await popupFor({ kind: 'notice', notice: notice('reservation_ready', 'r') }, 'en', answering({}));
    expect(held).toMatchObject({ title: 'The watch was reserved for you', description: 'Open the reservation to see where it stands.' });
  });
  it('speaks Arabic and keeps each name and amount in its own direction', async () => {
    const popup = await popupFor({ kind: 'offer-made', offer: offer({ organization_id: 'shop' }) }, 'ar',
      answering({ [LISTING]: watch('dealer', 'Watch Me Lebanon') }));
    expect(popup.title).toContain('\u2068كريم\u2069');
    expect(popup.title).toContain('\u2068Omega Seamaster\u2069');
    expect(popup.description).toContain('Watch Me Lebanon (ملف تجريبي، بلا ارتباط رسمي)');
    expect(popup.action).toBe('فتح العروض');
    expect(popup.title).not.toMatch(/wants|offer/);
  });
  it('writes an inspection result', async () => {
    const popup = await popupFor({ kind: 'inspection', listingId: 'w', result: 'passed' }, 'en', answering({ [LISTING]: watch('private', 'A private seller') }));
    expect(popup).toMatchObject({ title: 'Independent inspection passed for your Omega Seamaster', href: '/watches/w' });
  });
});
