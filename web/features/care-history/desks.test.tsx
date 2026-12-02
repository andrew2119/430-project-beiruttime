import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: asked.request, useSession: () => null, useSessionState: () => 'signed-out', signInHref: () => '' }));
vi.mock('@/lib/api/client', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/client')>('../../lib/api/client');
  return { ...actual, request: async () => { throw new actual.ApiError(404, 'not_found', 'Not found'); } };
});

import { ApiError } from '@/lib/api/client';
import { careJobRead } from '../orders/care-job';
import { careHistoryRead } from './read';

// Every customization job that exists carries a repair-desk quote, so a brand-desk read for one only logs a 404.
const quote = { lines: [{ id: 'a', label: 'Engraving', mandatory: true }], warranty_terms: 'Twelve months.', currency: 'USD', decision: { selected_line_ids: ['a'], amounts: { payable_minor: 18000 } }, diagnosis: 'Case back worn' };
const finished = { checked_at: '2026-11-01T08:00:00Z', quote_id: 'q1', business_name: null, parts: [] };
let missing: string[] = [];
function serve() {
  asked.request.mockImplementation(async (url: string) => {
    if (missing.some(desk => url.includes(`/${desk}/`))) throw new ApiError(404, 'not_found', 'Not found');
    if (url.includes('?order_kind=customization_job')) return { items: [{ id: 'job', order_kind: 'customization_job' }] };
    if (url.includes('?order_kind=')) return { items: [] };
    if (url.endsWith('/job') && url.includes('/orders/v1/orders/')) return { order: { order_kind: 'customization_job', organization_id: null, quote_id: 'q1' } };
    if (url.includes('-quotes/')) return quote;
    return { finished };
  });
}
const quoteReads = () => asked.request.mock.calls.map(([url]) => String(url)).filter(url => url.includes('-quotes/')).map(url => url.split('/pricing/v1/')[1]);

describe.each([
  ['the customer service history', async () => { const agreement = (await careHistoryRead('me').ask(new AbortController().signal)).jobs[0].agreement; return typeof agreement === 'object' ? agreement.work : undefined; }],
  ['a care job page', async () => (await careJobRead('me', 'job').ask(new AbortController().signal)).diagnosis],
])('%s reading a customization job', (_name, read) => {
  beforeEach(() => { asked.request.mockReset(); missing = []; serve(); });
  it('asks the repair desk only when it answers, so the brand desk is never asked and cannot log a 404', async () => {
    missing = ['brand-quotes'];
    expect(await read()).toBeTruthy();
    expect(quoteReads()).toEqual(['repair-quotes/q1']);
  });
  it('still falls back to the brand desk when the repair desk answers not found', async () => {
    missing = ['repair-quotes'];
    expect(await read()).toBeTruthy();
    expect(quoteReads()).toEqual(['repair-quotes/q1', 'brand-quotes/q1']);
  });
});
