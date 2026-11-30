import type { Page } from '@playwright/test';

/**
 * Identity's public seller reads as the service answers them. Only the published id has a page: its profile answers,
 * every other profile is refused with 403, and the seller-page question names the published id when it is asked about it.
 */
export async function serveSellerPage(page: Page, published: string, name: string, kind: 'private' | 'dealer' | 'brand') {
  await page.route('**/api/web/v1/identity/v1/public-profiles/*', (route) => {
    const url = new URL(route.request().url()), id = url.pathname.split('/').pop()!, ready = id === published;
    const verification = kind === 'private' ? 'private_seller_approved' : `${kind}_business_verified`;
    return route.fulfill({ status: ready ? 200 : 403, contentType: 'application/json', body: JSON.stringify({
      schema_version: 'public-profile.v1', subject_id: id, operation_id: url.searchParams.get('operation_id') ?? 'link-check',
      revision: ready ? 1 : 0, state: ready ? 'ready' : 'denied',
      identity: ready ? { name, city: null, kind, member_since: '2026-01-01T00:00:00Z', verification, logo: null, banner: null } : null,
      sales: { state: 'unavailable', released_count: null }, reviews: { state: 'unavailable', distribution: null },
      listings: { state: 'unavailable', page: 1, page_size: 20, total: null, items: [] },
    }) });
  });
  await page.route((url) => url.pathname === '/api/web/v1/identity/v1/public-seller-pages', (route) => {
    const asked = new URL(route.request().url()).searchParams;
    const found = (['business', 'account'] as const).find((side) => asked.get(side) === published) ?? null;
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' },
      body: JSON.stringify({ schema_version: 'public-seller-page.v1', page: found, id: found ? published : null }) });
  });
}
