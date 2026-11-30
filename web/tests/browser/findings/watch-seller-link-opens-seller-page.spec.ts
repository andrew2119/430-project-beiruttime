import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/**
 * The public seller page is addressed by the seller account the watch names. A link built from a shop's business
 * id opens "This seller has no public page", because the seller page service looks up account ids only.
 */
const ACCOUNT = '27fe364e-a31a-5e87-bd1b-5849dd4a217c', SHOP = '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
const cases = [
  { name: 'a shop', seller: { id: ACCOUNT, kind: 'dealer' } },
  { name: 'a shop whose watch also states a business id', seller: { id: ACCOUNT, profile_id: SHOP, kind: 'dealer' } },
  { name: 'a private seller', seller: { id: ACCOUNT, kind: 'private' } },
] as const;

for (const [locale, t] of [['en', en], ['ar', ar]] as const) {
  for (const { name, seller } of cases) {
    test(`the seller link on a watch from ${name} (${locale})`, async ({ page }) => {
      await serveCatalog(page, [listing(1)], { detail: () => ({ seller: { ...seller, display_name: 'Hamra Time House', completed_sales: 4, joined_at: null } }) });
      await openWatches(page, `/${locale}/watches/watch-1`);
      const link = page.getByRole('region', { name: t.seller }).getByRole('link', { name: t.seeSeller });
      await expect(link).toHaveAttribute('href', `/${locale}/sellers/${ACCOUNT}`);
    });
  }
}
