import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({locale:'en' as 'en'|'ar'}));
vi.mock('@/shell/locale-context', () => ({useLocale:() => state.locale}));
import AuctionExceptions from './view';
import { copy } from './copy';
describe('auction exceptions page', () => {
  it('refuses retract and remove-bid in plain words and offers no control in both languages', () => {
    for (const locale of ['en','ar'] as const) {
      state.locale = locale;
      const html = renderToStaticMarkup(<AuctionExceptions/>);
      expect(html).toContain(copy[locale].title);
      expect(html).toContain(copy[locale].intro);
      expect(html).toContain(copy[locale].refused);
      for (const control of ['<form','<button','<input','<textarea','<select','role="radiogroup"']) expect(html).not.toContain(control);
    }
  });
  it('sends sellers to their own auctions and everyone else to operations support', () => {
    for (const locale of ['en','ar'] as const) {
      state.locale = locale;
      const html = renderToStaticMarkup(<AuctionExceptions/>);
      expect(html).toContain(`href="/${locale}/seller/auctions">${copy[locale].sellerLink}</a>`);
      expect(html).toContain(`href="/${locale}/inbox">${copy[locale].supportLink}</a>`);
      expect(html).toContain(copy[locale].seller);
    }
  });
  it('draws both in-sentence links in the link ink with an underline, so they stand apart from the sentence', () => {
    const css = readFileSync(new URL('./view.css', import.meta.url), 'utf8');
    expect(css).toContain('.bt-auction-exceptions a { color: var(--primary-ink); text-decoration: underline;');
  });
  it('keeps the same words in both languages', () => {
    expect(Object.keys(copy.ar).sort()).toEqual(Object.keys(copy.en).sort());
  });
});
