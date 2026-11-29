import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WatchesFrame } from '../features/discovery/frames';
import { SellerFrame } from '../features/seller-profile/frame';
import { copy as sellerCopy } from '../features/seller-profile/copy';
import discoveryEn from '../features/discovery/en.json';
import discoveryAr from '../features/discovery/ar.json';
import servicesEn from '../features/service-directory/en.json';
import servicesAr from '../features/service-directory/ar.json';
import businessEn from '../features/business/en.json';
import businessAr from '../features/business/ar.json';

/* A loading frame draws a page title that is fixed page copy as its words, where the
 * page draws it, so the title lands without a placeholder bar swapping for words. */

const state = vi.hoisted(() => ({locale: 'en' as 'en' | 'ar'}));
vi.mock('../shell/locale', () => ({getLocale: async () => state.locale}));

/** The words a frame draws in the header's title slot; null when it draws a placeholder. */
function titleOf(markup: string) {
  const slot = markup.match(/<div class="hx-title">(.*?)<\/div>/)?.[1];
  if (slot === undefined) throw new Error('no title slot');
  return slot.includes('bt-shape-line') ? null : slot;
}
const escape = (text: string) => renderToStaticMarkup(<>{text}</>);

describe.each([['en', discoveryEn, servicesEn, businessEn], ['ar', discoveryAr, servicesAr, businessAr]] as const)('in %s', (locale, discovery, services, business) => {
  it('Watches draws its own title', () => {
    expect(titleOf(renderToStaticMarkup(<WatchesFrame copy={discovery}/>))).toBe(escape(discovery.title));
  });

  it('the seller profile draws its own title', () => {
    const t = sellerCopy[locale];
    expect(titleOf(renderToStaticMarkup(<SellerFrame label={t.loading} title={t.title}/>))).toBe(escape(t.title));
  });

  it('Services and Business draw their own titles', async () => {
    state.locale = locale;
    const {default: ServicesLoading} = await import('../app/(service-directory)/services/loading');
    const {default: BusinessLoading} = await import('../app/(business)/business/loading');
    expect(titleOf(renderToStaticMarkup(await ServicesLoading()))).toBe(escape(services.title));
    expect(titleOf(renderToStaticMarkup(await BusinessLoading()))).toBe(escape(business.title));
  });
});
