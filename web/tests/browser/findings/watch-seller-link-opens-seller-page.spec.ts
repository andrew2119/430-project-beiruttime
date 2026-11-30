import { expect, test } from '@playwright/test';
import { listing, openWatches, serveCatalog } from '../fixtures/catalog';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/**
 * On the demo a shop's watch linked "See this seller" to the person who listed it, and that page answers "not available".
 * The link follows the seller page id the watch states: the business for a shop, the person for a private seller.
 */
const PERSON = '27fe364e-a31a-5e87-bd1b-5849dd4a217c', SHOP = '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e';
const cases = [
  { name: 'a shop', seller: { id: PERSON, profile_id: SHOP, kind: 'dealer' }, opens: SHOP },
  { name: 'a private seller', seller: { id: PERSON, profile_id: PERSON, kind: 'private' }, opens: PERSON },
  { name: 'a private seller without a stated page', seller: { id: PERSON, kind: 'private' }, opens: PERSON },
  { name: 'a brand', seller: { id: PERSON, profile_id: null, kind: 'brand' }, opens: null },
  { name: 'a shop without a stated page', seller: { id: PERSON, kind: 'dealer' }, opens: null },
] as const;

for (const [locale, t] of [['en', en], ['ar', ar]] as const) {
  for (const { name, seller, opens } of cases) {
    test(`the seller link on a watch from ${name} (${locale})`, async ({ page }) => {
      await serveCatalog(page, [listing(1)], { detail: () => ({ seller: { ...seller, display_name: 'Hamra Time House', completed_sales: 4, joined_at: null } }) });
      await openWatches(page, `/${locale}/watches/watch-1`);
      const panel = page.getByRole('region', { name: t.seller });
      await expect(panel.getByRole('heading', { level: 3 }).first()).toBeVisible();
      const link = panel.getByRole('link', { name: t.seeSeller });
      if (opens) await expect(link).toHaveAttribute('href', `/${locale}/sellers/${opens}`);
      else await expect(link).toHaveCount(0);
    });
  }
}
