import { describe, expect, it } from 'vitest';
import { offerRoute } from './admission';
import { orderReviewHref } from './order-link';

describe('offer links', () => {
  it('opens an accepted offer on its own checkout page in the reader\'s language', () => {
    expect(orderReviewHref('en', 'order-1')).toBe('/en/checkout/order-1');
    expect(orderReviewHref('ar', 'a/b c')).toBe('/ar/checkout/a%2Fb%20c');
  });

  it('admits an offer only where the listing takes one', () => {
    expect(offerRoute('fixed_price', 'fixed')).toBe(true);
    expect(offerRoute('offer', 'seller_base')).toBe(true);
    expect(offerRoute('offer', 'fixed')).toBe(false);
    expect(offerRoute('auction', 'seller_base')).toBe(false);
  });
});
