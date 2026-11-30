import { beforeEach, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api/client', async original => ({ ...await original<typeof import('@/lib/api/client')>(), request }));
import { officialBusinesses, offering } from './official-list';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
const business = (id: string, kind: 'brand' | 'dealer', capabilities: string[]) => ({ id, public_name: id, kind, capabilities }) as unknown as OfficialBusiness;
beforeEach(() => request.mockReset());

it('reads the official list to its last page', async () => {
  const all = Array.from({ length: 27 }, (_, index) => business(`business-${index}`, 'dealer', ['servicing']));
  request.mockImplementation(async (path: string) => {
    const page = Number(new URL(path, 'https://example.invalid').searchParams.get('page'));
    return { items: all.slice((page - 1) * 25, page * 25), total: all.length, page, page_size: 25 };
  });
  await expect(officialBusinesses(new AbortController().signal)).resolves.toEqual(all);
  expect(request.mock.calls.map(call => call[0])).toEqual([1, 2].map(page => `/api/web/v1/identity/v2/businesses?page=${page}&page_size=25`));
});

it('refuses an answer that is not the page asked for', async () => {
  request.mockResolvedValue({ items: [], total: 0, page: 2, page_size: 25 });
  await expect(officialBusinesses(new AbortController().signal)).rejects.toMatchObject({ status: 503 });
});

it.each([
  { reason: 'a changed total', total: 27, ids: ['business-25'] },
  { reason: 'a repeated business', total: 26, ids: ['business-0'] },
  { reason: 'a short last page', total: 26, ids: [] },
])('rejects a roster scan with $reason', async ({ total, ids }) => {
  const first = Array.from({ length: 25 }, (_, index) => business(`business-${index}`, 'dealer', ['servicing']));
  request.mockResolvedValueOnce({ items: first, total: 26, page: 1, page_size: 25 })
    .mockResolvedValueOnce({ items: ids.map(id => business(id, 'dealer', ['servicing'])), total, page: 2, page_size: 25 });
  await expect(officialBusinesses(new AbortController().signal)).rejects.toMatchObject({ status: 503, code: 'unavailable' });
});

it('counts customization for brands only', () => {
  const all = [business('brand', 'brand', ['customization']), business('dealer', 'dealer', ['customization', 'servicing'])];
  expect(offering(all, 'customization').map(item => item.id)).toEqual(['brand']);
  expect(offering(all, 'servicing').map(item => item.id)).toEqual(['dealer']);
});
