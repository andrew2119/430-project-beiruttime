import { describe, expect, it } from 'vitest';
import { quoteCanDecide, retainQuoteContent } from './review-state';

describe('brand quote review state', () => {
  it('keeps shown content only across a read failure that can recover', () => {
    expect(retainQuoteContent(true, false)).toBe(true);
    expect(retainQuoteContent(true, true)).toBe(true);
    expect(retainQuoteContent(true, true, 503)).toBe(true);
    expect(retainQuoteContent(true, true, 403)).toBe(false);
    expect(retainQuoteContent(false, false)).toBe(false);
  });

  it('lets only the addressed customer decide an issued quote under the current policy', () => {
    expect(quoteCanDecide(true, 2, 'issued')).toBe(true);
    expect(quoteCanDecide(false, 2, 'issued')).toBe(false);
    expect(quoteCanDecide(true, 1, 'issued')).toBe(false);
    expect(quoteCanDecide(true, 2, 'accepted')).toBe(false);
  });
});
