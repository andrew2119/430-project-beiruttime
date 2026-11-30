import type { ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({
  seller: undefined as unknown, page: null as string | null,
  ask: (async () => null) as (context: { signal: AbortSignal }) => Promise<unknown>,
}));
const api = vi.hoisted(() => ({ dealerListings: vi.fn(), detail: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: { queryFn: typeof state.ask }) => {
  state.ask = options.queryFn;
  return { data: state.seller };
} }));
vi.mock('@/features/discovery/api', () => ({ discoveryApi: api }));
vi.mock('@/features/discovery/seller-page', () => ({ useWatchSellerPage: () => state.page }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('./components', () => ({ useCopy: () => ({ viewProfile: 'View profile' }) }));
import { BusinessProfileLink } from './profile-link';
const ask = () => { BusinessProfileLink({ business: 'business-record' }); return state.ask({ signal: new AbortController().signal }); };

beforeEach(() => { state.seller = undefined; state.page = null; api.dealerListings.mockReset(); api.detail.mockReset(); });

it('shows no link until a profile page is found', () => {
  expect(BusinessProfileLink({ business: 'business-record' })).toBeNull();
});

it('opens the profile page that was found', () => {
  state.page = 'listing-account';
  const link = BusinessProfileLink({ business: 'business-record' }) as ReactElement<{ href: string; children: string }>;
  expect(link.props.href).toBe('/en/sellers/listing-account');
  expect(link.props.children).toBe('View profile');
});

it('reads the listing accounts from one watch the business has on sale', async () => {
  const seller = { id: 'listing-account', profile_id: 'business-record', kind: 'dealer' };
  api.dealerListings.mockResolvedValue({ items: [{ id: 'first-watch' }, { id: 'second-watch' }] });
  api.detail.mockResolvedValue({ seller });
  await expect(ask()).resolves.toEqual(seller);
  expect(api.detail.mock.calls.map(call => call[0])).toEqual(['first-watch']);
});

it('asks nothing more for a business with no watch on sale', async () => {
  api.dealerListings.mockResolvedValue({ items: [] });
  await expect(ask()).resolves.toBeNull();
  expect(api.detail).not.toHaveBeenCalled();
});

it('ignores a watch that names another business', async () => {
  api.dealerListings.mockResolvedValue({ items: [{ id: 'first-watch' }] });
  api.detail.mockResolvedValue({ seller: { id: 'listing-account', profile_id: 'another-record', kind: 'dealer' } });
  await expect(ask()).resolves.toBeNull();
});
