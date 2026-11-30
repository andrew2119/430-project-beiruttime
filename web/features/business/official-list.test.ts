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

it('counts customization for brands only', () => {
  const all = [business('brand', 'brand', ['customization']), business('dealer', 'dealer', ['customization', 'servicing'])];
  expect(offering(all, 'customization').map(item => item.id)).toEqual(['brand']);
  expect(offering(all, 'servicing').map(item => item.id)).toEqual(['dealer']);
});
