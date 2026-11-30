import type { Page } from '@playwright/test';

/** Identity's public profile as the service answers it: the published id has a page, every other id is refused with 403. */
export const serveSellerPage = (page: Page, published: string, name: string, kind: 'private' | 'dealer' | 'brand') =>
  page.route('**/api/web/v1/identity/v1/public-profiles/*', (route) => {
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
